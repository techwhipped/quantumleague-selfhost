// QLClient.dll - lets Quantum League log in to our private backend without Steam.
//
// The game only starts its backend login from Steam (encrypted app ticket -> login-steam). With the
// Null online subsystem nothing logs in and the menu stays greyed out. The game also has its own
// username/password login (UFUNCTION NGDLogin on UNGDGameInstance -> POST login-userpass), but no
// shipped Blueprint calls it. This DLL hooks UTimeWatchGameInstance::Init through its vtable slot and,
// right after the original Init (which creates the backend account object), starts that login with the
// name from -QLUser=<name> (and optional -QLPass=<pass>). Everything runs on the game thread.
//
// Loaded early by tools/start-client.py / start-server.py. The exe on disk is never changed.
#include <windows.h>
#include <cstdint>
#include <cstdarg>
#include <cstdio>
#include <cwchar>
#include <initializer_list>

namespace {

constexpr uintptr_t kImageBase = 0x140000000;
constexpr uintptr_t kInitVtableSlot = 0x142D31110;   // UTimeWatchGameInstance vtable: Init
constexpr uintptr_t kInitFunc = 0x14076DEC0;          // UTimeWatchGameInstance::Init (expected slot value)
constexpr uintptr_t kLoginUserPass = 0x140395CC0;     // UNGDBackendAccount login-userpass(const FString& user, const FString& pass)
constexpr size_t kBackendAccountOffset = 0x1A0;      // UNGDGameInstance -> UNGDBackendAccount*
// Not the NGDLogin wrapper (0x1406F1E60): it also sets GameInstance+0x208, and then AMainMenuHUD's
// login handler only shows "Connected through NGD Login" and never loads profile/inventory.

struct FString {               // UE4 TArray<TCHAR>
    const wchar_t* Data;
    int32_t Num;               // characters including the terminator
    int32_t Max;
};

using InitFn = void(__fastcall*)(void* self);
using LoginFn = void(__fastcall*)(void* self, const FString* user, const FString* pass);

uintptr_t g_slide = 0;
InitFn g_origInit = nullptr;
wchar_t g_user[64] = L"Player";
wchar_t g_pass[64] = L"";
wchar_t g_logPath[MAX_PATH] = L"";

void Log(const char* fmt, ...) {
    if (!g_logPath[0]) return;
    FILE* f = nullptr;
    if (_wfopen_s(&f, g_logPath, L"a") != 0 || !f) return;
    SYSTEMTIME t; GetLocalTime(&t);
    fprintf(f, "[%02d:%02d:%02d.%03d] ", t.wHour, t.wMinute, t.wSecond, t.wMilliseconds);
    va_list ap; va_start(ap, fmt); vfprintf(f, fmt, ap); va_end(ap);
    fputc('\n', f);
    fclose(f);
}

// -QLUser=Name / -QLPass=secret from the game's command line (letters, digits, _ - . only for the name)
void ReadArg(const wchar_t* key, wchar_t* out, size_t cap) {
    const wchar_t* cmd = GetCommandLineW();
    const wchar_t* p = wcsstr(cmd, key);
    if (!p) return;
    p += wcslen(key);
    size_t n = 0;
    while (*p && *p != L' ' && *p != L'"' && n + 1 < cap) out[n++] = *p++;
    out[n] = 0;
}

void* g_gameInstance = nullptr;
extern DWORD g_gameThread;
bool g_isServer = false;
// GIsClient (read e.g. by UNetDriver::GetNetMode at VA 0x141c85a03). UGameEngine::Init runs the game
// instance's Init first and only then creates the viewport + local player "if (GIsClient)". Clearing it
// here (server copy only) means the server never gets a local player - like a real dedicated server.
// Otherwise that player sits in every match without a team and the match never leaves WAITING_DATA.
constexpr uintptr_t kGIsClient = 0x143EED559;

void __fastcall HookedInit(void* self) {
    g_origInit(self);
    g_gameInstance = self;
    g_gameThread = GetCurrentThreadId();
    if (g_isServer) {
        *reinterpret_cast<uint8_t*>(kGIsClient + g_slide) = 0;
        Log("server: GIsClient cleared - no local player");
    }   // creates the backend account object (GameInstance+0x1a0)
    FString user{ g_user, static_cast<int32_t>(wcslen(g_user) + 1), static_cast<int32_t>(wcslen(g_user) + 1) };
    FString pass{ g_pass, static_cast<int32_t>(wcslen(g_pass) + 1), static_cast<int32_t>(wcslen(g_pass) + 1) };
    void* account = *reinterpret_cast<void**>(reinterpret_cast<uint8_t*>(self) + kBackendAccountOffset);
    Log("GameInstance Init done (%p), backend account %p - login-userpass as '%ls'", self, account, g_user);
    if (account) reinterpret_cast<LoginFn>(kLoginUserPass + g_slide)(account, &user, &pass);
}

// Avatars are Steam's: without Steam the online service has none and the menu shows white squares. Its GetAvatar (vtable +0x2a8) answers through
// a TFunction<void(UTexture2D*)>; ours gives it the game's own portrait of the athlete picked in the game (its Game.ini), the way the game itself calls back
// when it has no user (VA 0x14046eff4).
constexpr uintptr_t kGetAvatarSlots[] = { 0x142BDAE58, 0x142BDB280 };
constexpr uintptr_t kGetAvatarFunc = 0x14046EFB0, kStaticLoadObject = 0x140BDF2F0, kTexture2DClass = 0x141FF2C00;
struct Callback { void(__fastcall* Call)(void* functor, void** texture); void* Pad; uint8_t* Heap; void* Pad2; uint8_t Inline[32]; };

const char* FaceOf(void* user);   // a friend's or roommate's athlete; null: not one of them (the player)
void* Portrait(void* user) {
    wchar_t f[32] = L"", face[32] = L"bjarne", dir[MAX_PATH] = L"", file[MAX_PATH];
    ReadArg(L"-QLFace=", f, 32); ReadArg(L"-QLLog=", dir, MAX_PATH);
    swprintf_s(file, L"%ls\\Saved\\Config\\WindowsNoEditor\\Game.ini", dir);
    FILE* ini = nullptr; char line[512], sku[32];
    if (dir[0] && !_wfopen_s(&ini, file, L"r") && ini) {
        while (fgets(line, sizeof(line), ini)) if (sscanf_s(line, "ActiveCharacterSKU=timewatch.items.char.%31[a-z0-9_]", sku, 32) == 1) swprintf_s(f, L"%hs", sku);
        fclose(ini);
    }
    if (const char* theirs = FaceOf(user)) swprintf_s(f, L"%hs", theirs);
    if (_wcsicmp(f, L"hel") == 0) wcscpy_s(f, L"levka");   // the game has no picture of Hel (or Axel): it uses Levka's (and Bjarne's) too
    for (const wchar_t* k : { L"bjarne", L"jackie", L"justin", L"levka", L"toure", L"violet" }) if (_wcsicmp(f, k) == 0) wcscpy_s(face, k);
    wchar_t path[128]; swprintf_s(path, L"/Game/HUD/Assets/Textures/Portraits/%ls.%ls", face, face);
    void* cls = reinterpret_cast<void*(__fastcall*)()>(kTexture2DClass + g_slide)();
    using LoadFn = void*(__fastcall*)(void* cls, void* outer, const wchar_t* name, const wchar_t* file, uint32_t flags, void* sandbox, bool reconcile);
    void* t = reinterpret_cast<LoadFn>(kStaticLoadObject + g_slide)(cls, nullptr, path, nullptr, 0, nullptr, true);
    static wchar_t told[32] = L"";
    if (wcscmp(told, face) != 0) { wcscpy_s(told, face); Log("avatar: %ls -> %p", path, t); }
    return t;
}

void** __fastcall HookedGetAvatar(void* self, void** out, void* user, Callback* cb) {
    void* texture = cb && cb->Call ? Portrait(user) : nullptr;
    if (!texture) return reinterpret_cast<void**(__fastcall*)(void*, void**, void*, Callback*)>(kGetAvatarFunc + g_slide)(self, out, user, cb);
    uint8_t* at = cb->Heap ? cb->Heap : cb->Inline;
    auto vt = *reinterpret_cast<uintptr_t**>(at);
    cb->Call(reinterpret_cast<void*(__fastcall*)(void*)>(vt[1])(at), &texture);
    out[0] = out[1] = nullptr;
    reinterpret_cast<void(__fastcall*)(void*)>(vt[2])(at);   // the callback is ours to destroy, as in the original
    return out;
}

// ---- the party, and the players of a custom room as members of it ----
void* MakeJumpStubNear(uintptr_t moduleBase, void* target);
// The menu's party and the Custom Match lobby's Team 1 / Team 2 slots are drawn from the online service's PartyMembers (service+0xE8: an array of
// { UTWPartyMember*, flag }), set by its UpdatePartyData. Without Steam only the player is in it. The launcher writes who else is in their room to
// <QLLog>/room.txt ("me <team>", then "<account id> <name> <team>" lines), and they are added to every update as members of our own making.
// UTWPartyMember: +0x28 FString id (hex), +0x38 FString name, +0x50 FString account id, +0x60 int team (999: spectator), +0x64 int slot in that team.
struct PartyEntry { uint8_t* member; uint64_t flag; };
struct PartyArray { PartyEntry* Data; int32_t Num, Max; };
struct Roommate { char hex[48], id[48], name[32]; int team; };
Roommate g_room[4]; int g_roomSize = 0, g_mySeat = -1, g_lastSeat = -1;
void SetFString(FString* out, const char* text);
bool Readable(const void* p, size_t n);
bool SameText(const FString* a, const char* b);
constexpr uintptr_t kPartyMemberClass = 0x1408CA210, kNewObject = 0x1402CE8E0, kGrow16 = 0x1402DCF50;

// Not one the game made: ours start with "514C" and are 36 long.
bool IsOurs(uint8_t* m) { auto* h = reinterpret_cast<FString*>(m + 0x28); return h->Data && h->Num == 37 && wcsncmp(h->Data, L"514C", 4) == 0; }
void AddMember(PartyArray* list, uint8_t* m) {
    const int32_t at = list->Num++;
    if (list->Num > list->Max) reinterpret_cast<void(__fastcall*)(PartyArray*, int32_t)>(kGrow16 + g_slide)(list, at);
    list->Data[at] = { m, 0 };
}
void FillParty(uint8_t* service, PartyArray* list) {
    if (!list || !list->Data || list->Num < 1 || list->Num > 16) return;
    int32_t kept = 0;   // the game also hands back the list it has (SWITCH TEAMS), with ours in it: they are added again below
    for (int32_t i = 0; i < list->Num; ++i) if (list->Data[i].member && !IsOurs(list->Data[i].member)) list->Data[kept++] = list->Data[i];
    list->Num = kept;
    if (!kept) return;
    uint8_t* me = list->Data[0].member;
    if (!me) return;
    if (list->Num == 1) {   // alone: that is us. It showed "720066006F00..." (the online id as hex, far longer than any name) instead of the name
        auto* name = reinterpret_cast<FString*>(me + 0x38);
        const int32_t n = static_cast<int32_t>(wcslen(g_user)) + 1;
        if (name->Data && name->Num >= n && n > 1 && wcscmp(name->Data, g_user) != 0) { memcpy(const_cast<wchar_t*>(name->Data), g_user, n * sizeof(wchar_t)); name->Num = n; }
        auto& team = *reinterpret_cast<int32_t*>(me + 0x60);
        if (g_mySeat >= 0) { team = g_lastSeat = g_mySeat == 2 ? 999 : g_mySeat; g_mySeat = -1; }   // picked in the launcher
        else if (team != g_lastSeat) {   // picked in the game (SWITCH TEAMS): the launcher passes it on
            if (g_lastSeat >= 0 && (team == 0 || team == 1 || team == 999)) {
                wchar_t dir[MAX_PATH] = L"", file[MAX_PATH]; ReadArg(L"-QLLog=", dir, MAX_PATH); swprintf_s(file, L"%ls\\seat.txt", dir);
                FILE* f = nullptr; if (dir[0] && !_wfopen_s(&f, file, L"w") && f) { fprintf(f, "%d", team == 999 ? 2 : team); fclose(f); }
            }
            g_lastSeat = team;
            if (g_roomSize == 1 && g_room[0].team == team) g_room[0].team = 1 - team;   // two players change places (the backend does the same)
        }
    }
    const int cap[3] = { 2, 2, 3 }; int used[3] = {};   // the lobby's slots. It uses team and slot without checking them: never out of range
    for (int32_t i = 0; i < list->Num; ++i) {
        uint8_t* m = list->Data[i].member;
        if (!m) continue;
        auto& team = *reinterpret_cast<int32_t*>(m + 0x60);
        int k = team == 999 ? 2 : team == 1 ? 1 : 0;
        if (used[k] >= cap[k]) k = k == 0 ? 1 : 0;
        team = k == 2 ? 999 : k;
        *reinterpret_cast<int32_t*>(m + 0x64) = used[k]++;
    }
    auto* now = reinterpret_cast<PartyArray*>(service + 0xE8);
    if (!*reinterpret_cast<void**>(service + 0xD8)) return;   // its party is still being made: more than one member now crashes the menu (VA 0x14085B0C8)
    for (int r = 0; r < g_roomSize; ++r) {
        int k = g_room[r].team == 2 ? 2 : g_room[r].team == 1 ? 1 : 0;
        if (used[k] >= cap[k]) k = k == 0 ? 1 : 0;
        if (used[k] >= cap[k]) continue;
        uint8_t* m = nullptr;
        for (int32_t i = 0; i < now->Num && !m; ++i) if (now->Data[i].member && SameText(reinterpret_cast<FString*>(now->Data[i].member + 0x28), g_room[r].hex)) m = now->Data[i].member;
        if (!m) {
            void* cls = reinterpret_cast<void*(__fastcall*)()>(kPartyMemberClass + g_slide)();
            m = reinterpret_cast<uint8_t*(__fastcall*)(void*, void*, uint64_t, uint32_t, void*, bool, void*)>(kNewObject + g_slide)(service, cls, 0, 0, nullptr, false, nullptr);
            if (!m) continue;
            SetFString(reinterpret_cast<FString*>(m + 0x28), g_room[r].hex);
            SetFString(reinterpret_cast<FString*>(m + 0x50), g_room[r].id);
        }
        SetFString(reinterpret_cast<FString*>(m + 0x38), g_room[r].name);
        m[0x69] = m[0x6A] = 1;   // bPlayerUnlockedCasual, bPlayerUnlockedRanked: without them Ranked was "not unlocked by a party member"
        *reinterpret_cast<int32_t*>(m + 0x60) = k == 2 ? 999 : k;
        *reinterpret_cast<int32_t*>(m + 0x64) = used[k]++;
        AddMember(list, m);
    }
}

// Leaving the party while the local player is already gone (the game closing) crashed in "update party data" (vtable +0x358): it reads that player.
constexpr uintptr_t kPartyDataSlots[] = { 0x142BDAF08, 0x142BDB330 }, kPartyDataFunc = 0x1404732E0, kLocalPlayer = 0x14046F600;
void __fastcall HookedPartyData(void* self, void* members) {
    if (!reinterpret_cast<void*(__fastcall*)(void*)>(kLocalPlayer + g_slide)(self)) { Log("party data with no local player: skipped"); return; }
    FillParty(static_cast<uint8_t*>(self), static_cast<PartyArray*>(members));
    reinterpret_cast<void(__fastcall*)(void*, void*)>(kPartyDataFunc + g_slide)(self, members);
}

void HookOnlineService() {
    for (uintptr_t va : kPartyDataSlots) {
        auto* slot = reinterpret_cast<uintptr_t*>(va + g_slide);
        if (*slot != kPartyDataFunc + g_slide) { Log("party data slot %p: unexpected - not hooking", (void*)va); continue; }
        DWORD old; VirtualProtect(slot, sizeof(*slot), PAGE_READWRITE, &old);
        *slot = reinterpret_cast<uintptr_t>(&HookedPartyData);
        VirtualProtect(slot, sizeof(*slot), old, &old);
    }
    for (uintptr_t va : kGetAvatarSlots) {
        auto* slot = reinterpret_cast<uintptr_t*>(va + g_slide);
        if (*slot != kGetAvatarFunc + g_slide) { Log("avatar slot %p: unexpected - not hooking", (void*)va); continue; }
        DWORD old; VirtualProtect(slot, sizeof(*slot), PAGE_READWRITE, &old);
        *slot = reinterpret_cast<uintptr_t>(&HookedGetAvatar);
        VirtualProtect(slot, sizeof(*slot), old, &old);
    }
}

void PatchCode(uintptr_t va, const uint8_t* expect, size_t n, const char* what) {
    auto* p = reinterpret_cast<uint8_t*>(va + g_slide);
    if (memcmp(p, expect, n) != 0) { Log("%s: unexpected bytes - not patching", what); return; }
    DWORD old;
    VirtualProtect(p, n, PAGE_EXECUTE_READWRITE, &old);
    memset(p, 0x90, n);
    VirtualProtect(p, n, old, &old);
    FlushInstructionCache(GetCurrentProcess(), p, n);
    Log("%s: patched", what);
}

// Without Steam the online service never creates its party session, so Play does nothing.
// After AMainMenuHUD's after-login handler (VA 0x140802bc0, game thread) we call the service's own
// "Creating Session" method (vtable +0x380 = VA 0x14046e2a0); the game's normal flow continues from there
// (OnSessionCreateComplete -> beacon listener -> party). The two calls into the handler (from the
// OnLoginComplete thunk and from HUD BeginPlay) are redirected through a jump stub near the module.
constexpr uintptr_t kHudAfterLogin = 0x140802BC0;
constexpr uintptr_t kHudCallSites[] = { 0x14089975A, 0x140813585 };
constexpr size_t kOnlineServiceOffset = 0x1B0;        // UNGDGameInstance -> online service object
constexpr size_t kCreateSessionSlot = 0x380;
constexpr uintptr_t kCreateSessionFunc = 0x14046E2A0;
using HudAfterLoginFn = void(__fastcall*)(void* hud, bool ok, void* msg);
void* g_partyHud = nullptr;   // the menu the party was made for: leaving a match opens a new menu, which needs a new party

void CreateParty(const char* why) {
    void* service = g_gameInstance ? *reinterpret_cast<void**>(reinterpret_cast<uint8_t*>(g_gameInstance) + kOnlineServiceOffset) : nullptr;
    if (!service) { Log("party: no online service object"); return; }
    uintptr_t fn = (*reinterpret_cast<uintptr_t**>(service))[kCreateSessionSlot / sizeof(uintptr_t)];
    if (fn != kCreateSessionFunc + g_slide) { Log("party: service %p slot +0x380 is %p, expected %p - not calling", service, (void*)fn, (void*)(kCreateSessionFunc + g_slide)); return; }
    Log("party: creating session on online service %p (%s)", service, why);
    reinterpret_cast<void(__fastcall*)(void*)>(fn)(service);
}

// PLAY calls StartMatchmaking on the party object without checking it: null crashed the game (2026-12-07, pressing PLAY
// after coming back from a match). No party: make one, and the next press works.
constexpr uintptr_t kStartMatchmaking = 0x1407D33F0, kStartMatchmakingCall = 0x1408035B6;
void __fastcall HookedStartMatchmaking(void* party, uint8_t queue) {
    if (!party) { Log("PLAY pressed with no party"); CreateParty("PLAY"); return; }
    reinterpret_cast<void(__fastcall*)(void*, uint8_t)>(kStartMatchmaking + g_slide)(party, queue);
}

// -QLAutoPlay (tests): presses PLAY (Casual 1 vs 1) by itself a few seconds after the menu opens. A thread timer, so it runs on the game
// thread when the game pumps its window messages. VA 0x140803200 = the menu's "start this queue".
constexpr uintptr_t kHudStartQueue = 0x140803200;
bool g_autoPlay = false;
void* g_autoHud = nullptr;
void CALLBACK AutoPlay(HWND, UINT, UINT_PTR id, DWORD) {
    KillTimer(nullptr, id);
    if (!g_autoHud) return;
    wchar_t q[8] = L"1"; ReadArg(L"-QLAutoPlay=", q, 8);
    Log("auto play: queue %ls", q);
    void* hud = g_autoHud; g_autoHud = nullptr;
    reinterpret_cast<void(__fastcall*)(void*, uint8_t)>(kHudStartQueue + g_slide)(hud, static_cast<uint8_t>(_wtoi(q)));   // ETWMatchQueueType: 0 = none, 1 = CasualSingles
}

// <QLLog>/play.txt: the launcher says the custom room this player has a seat in has started. Press PLAY (the backend sends them to the room), but only
// in the menu: the world must still be the one that menu belongs to.
void* g_menuWorld = nullptr;
void* World() { return g_gameInstance ? reinterpret_cast<void*(__fastcall*)(void*)>((*reinterpret_cast<uintptr_t**>(g_gameInstance))[0x150 / 8])(g_gameInstance) : nullptr; }
// ---- the game's own friend list (the + in the menu) and its invite popup, with the launcher's friends ----
// <QLLog>/friends.txt: "<account id> <name>" for every friend who is online. The service keeps its friends at +0x160 (an array of shared pointers to
// FOnlineFriend) and tells the menu about a new list through the delegate at +0x40. Ours are FOnlineFriend and FUniqueNetId look-alikes, as far as the
// menu uses them. Clicking one is InviteFriend (vtable +0x2d8): it goes to <QLLog>/invite.txt. An invite for this player comes as <QLLog>/invited.txt
// (who from): the menu's own Yes / No popup (VA 0x140801220); Yes is AcceptInvite (vtable +0x2e0): <QLLog>/accept.txt.
struct RefCount { void** vt; int32_t shared, weak; };
struct FakeId { void** vt; FakeId* weakThis; RefCount* weakCount; RefCount count; char text[48]; uint8_t bytes[16]; };
struct FakeFriend { void** vt; RefCount count; FakeId id; char name[32], face[16]; uint8_t presence[256]; };
void Nothing(void*) {}
void* Null(void*) { return nullptr; }
bool __fastcall IdIs(FakeId* a, FakeId* b) {
    if (a == b) return true;
    if (!b || reinterpret_cast<int(__fastcall*)(void*)>(b->vt[3])(b) != 16) return false;
    return memcmp(a->bytes, reinterpret_cast<const void*(__fastcall*)(void*)>(b->vt[2])(b), 16) == 0;
}
const uint8_t* __fastcall IdBytes(FakeId* a) { return a->bytes; }
int __fastcall IdSize(FakeId*) { return 16; }
bool __fastcall IdValid(FakeId*) { return true; }
FString* __fastcall IdText(FakeId* a, FString* out) { *out = {}; SetFString(out, a->text); return out; }
void** __fastcall FriendId(FakeFriend* f, void** out) { out[0] = &f->id; out[1] = &f->id.count; ++f->id.count.shared; return out; }
FString* __fastcall FriendName(FakeFriend* f, FString* out) { *out = {}; SetFString(out, f->name); return out; }
bool __fastcall FriendAttribute(FakeFriend*) { return false; }
void* __fastcall FriendPresence(FakeFriend* f) { return f->presence; }
void* g_refVt[2] = { reinterpret_cast<void*>(&Nothing), reinterpret_cast<void*>(&Nothing) };
void* g_idVt[8] = { reinterpret_cast<void*>(&IdIs), reinterpret_cast<void*>(&Nothing), reinterpret_cast<void*>(&IdBytes), reinterpret_cast<void*>(&IdSize), reinterpret_cast<void*>(&IdValid), reinterpret_cast<void*>(&IdText), reinterpret_cast<void*>(&IdText), reinterpret_cast<void*>(&Null) };
void* g_friendVt[10] = { reinterpret_cast<void*>(&Nothing), reinterpret_cast<void*>(&FriendId), reinterpret_cast<void*>(&FriendName), reinterpret_cast<void*>(&FriendName), reinterpret_cast<void*>(&FriendAttribute), reinterpret_cast<void*>(&Null),
    reinterpret_cast<void*>(&Null), reinterpret_cast<void*>(&FriendPresence), reinterpret_cast<void*>(&Null), reinterpret_cast<void*>(&Null) };
FakeFriend g_friends[64]; int g_friendCount = 0;   // never freed or moved: the game may keep pointers to them
char g_inviter[32] = "";

bool ProfileFile(const wchar_t* name, wchar_t* out) { wchar_t dir[MAX_PATH] = L""; ReadArg(L"-QLLog=", dir, MAX_PATH); if (dir[0]) swprintf_s(out, MAX_PATH, L"%ls\\%ls", dir, name); return dir[0] != 0; }
bool ReadText(const wchar_t* name, char* text, size_t cap, bool take) {
    wchar_t file[MAX_PATH]; FILE* f = nullptr; text[0] = 0;
    if (!ProfileFile(name, file) || _wfopen_s(&f, file, L"rb") || !f) return false;
    text[fread(text, 1, cap - 1, f)] = 0; fclose(f);
    if (take) DeleteFileW(file);
    return true;
}
void WriteText(const wchar_t* name, const char* text) { wchar_t file[MAX_PATH]; FILE* f = nullptr; if (ProfileFile(name, file) && !_wfopen_s(&f, file, L"wb") && f) { fputs(text, f); fclose(f); } }

FakeFriend* Person(const char* id, const char* name, const char* face) {
    FakeFriend* f = nullptr;
    for (int i = 0; i < g_friendCount; ++i) if (strcmp(g_friends[i].id.text, id) == 0) f = &g_friends[i];
    if (!f) {
        if (g_friendCount >= 64) return nullptr;
        f = &g_friends[g_friendCount++];
        f->vt = g_friendVt; f->count = { g_refVt, 1 << 20, 1 << 20 };
        f->id.vt = g_idVt; f->id.count = { g_refVt, 1 << 20, 1 << 20 }; f->id.weakThis = &f->id; f->id.weakCount = &f->id.count;
        strcpy_s(f->id.text, id);
        char hex[40]; int n = 0; for (const char* p = id; *p && n < 32; ++p) if (*p != '-') hex[n++] = *p; hex[n] = 0;
        for (int i = 0; i < 16; ++i) { unsigned v = 0; sscanf_s(hex + i * 2, "%2x", &v); f->id.bytes[i] = static_cast<uint8_t>(v); }
        *reinterpret_cast<uint32_t*>(f->presence + 0x10) = 0x0F;   // online, playing, playing this game
    }
    strcpy_s(f->name, name); if (face[0]) strcpy_s(f->face, face);
    return f;
}
// The id a party member's hex text stands for (vtable +0x2c0; without Steam the game answers "none", so it never knew which member is the player and
// showed them in their own party). Ours: that person. Anything else is the player.
void** __fastcall HookedIdFromHex(void* service, void** out, FString* hex) {
    out[0] = out[1] = nullptr;
    FakeFriend* f = nullptr;
    if (hex->Data && hex->Num == 37 && wcsncmp(hex->Data, L"514C", 4) == 0)
        for (int i = 0; i < g_friendCount && !f; ++i) { char h[40]; int n = 0; for (const char* p = g_friends[i].id.text; *p; ++p) if (*p != '-') h[n++] = static_cast<char>(toupper(*p)); h[n] = 0; bool same = true; for (int k = 0; k < 32 && same; ++k) same = hex->Data[4 + k] == static_cast<wchar_t>(h[k]); if (same) f = &g_friends[i]; }
    if (f) FriendId(f, out);
    else reinterpret_cast<void**(__fastcall*)(void*, void**)>((*reinterpret_cast<uintptr_t**>(service))[0x278 / 8])(service, out);
    if (hex->Data) reinterpret_cast<void(__fastcall*)(const void*)>(0x14094E660 + g_slide)(hex->Data);   // (given to us)
    return out;
}

const char* FaceOf(void* user) { for (int i = 0; i < g_friendCount; ++i) if (&g_friends[i].id == user) return g_friends[i].face; return nullptr; }

void FriendsChanged(uint8_t* service) {
    static char last[4096] = "-", text[4096];
    ReadText(L"friends.txt", text, sizeof(text), false);
    if (strcmp(text, last) == 0) return;
    strcpy_s(last, text);
    auto* list = reinterpret_cast<PartyArray*>(service + 0x160);
    if (list->Num < 0 || list->Num > 64) return;
    for (int32_t i = 0; i < list->Num; ++i) {   // only ours are ever in it
        auto* f = reinterpret_cast<FakeFriend*>(list->Data[i].member);
        if (f < g_friends || f >= g_friends + 64) { Log("friends: the game has its own - left alone"); return; }
        --f->count.shared;
    }
    list->Num = 0;
    char* next = nullptr;
    for (char* line = strtok_s(text, "\r\n", &next); line; line = strtok_s(nullptr, "\r\n", &next)) {
        char id[48], name[32], face[16] = "";
        if (sscanf_s(line, "%47s %31s %15s", id, 48, name, 32, face, 16) < 2 || strlen(id) != 36) continue;
        FakeFriend* f = Person(id, name, face);
        if (!f) break;
        ++f->count.shared;
        AddMember(list, reinterpret_cast<uint8_t*>(f));
        list->Data[list->Num - 1].flag = reinterpret_cast<uint64_t>(&f->count);
    }
    Log("friends: %d online", list->Num);
    reinterpret_cast<void(__fastcall*)(void*)>(0x1402D0FD0 + g_slide)(service + 0x40);
}
void __fastcall HookedInviteFriend(void*, FakeId* id) {
    for (int i = 0; i < g_friendCount; ++i) if (&g_friends[i].id == id) { Log("invite: %hs", g_friends[i].name); WriteText(L"invite.txt", g_friends[i].name); }
}
// NO in the invite popup (VA 0x140801220) runs nothing of ours: it only closes it. The popup is a layer on the menu's stack (manager VA 0x14030BED0,
// TArray at +0x328): the top layer just after the invite came is the popup; once the top is something else and YES never came, it was NO
// (<QLLog>/decline.txt, so the launcher declines it too - or the leader's next invite would not show for five minutes).
ULONGLONG g_inviteShownAt = 0;
bool PopupOpen() {   // a popup widget in the menu's top layer, found the way the game looks for one before showing another (VA 0x14030E4E0)
    auto* m = g_partyHud ? reinterpret_cast<uint8_t*(__fastcall*)(void*)>(0x14030BED0 + g_slide)(g_partyHud) : nullptr;
    if (!m || !Readable(m + 0x328, 0x10)) return false;
    auto** layers = *reinterpret_cast<void***>(m + 0x328); const int n = *reinterpret_cast<int32_t*>(m + 0x330);
    if (n < 1 || n > 64 || !layers || !Readable(layers + n - 1, 8) || !layers[n - 1]) return false;
    void* cls = reinterpret_cast<void*(__fastcall*)()>(0x14030F5A0 + g_slide)();
    FString none{};
    return reinterpret_cast<void*(__fastcall*)(void*, void*, void*, FString*)>(0x14030BFA0 + g_slide)(layers[n - 1], cls, nullptr, &none) != nullptr;
}
void InviteDeclined() {   // on the menu's timer
    static bool seen = false; static ULONGLONG gone = 0;
    if (!g_inviter[0] || !g_inviteShownAt) { seen = false; gone = 0; return; }
    const bool open = PopupOpen();
    if (open) { if (!seen) Log("invite popup open"); seen = true; gone = 0; return; }
    if (!seen) { if (GetTickCount64() - g_inviteShownAt > 5000) { Log("invite popup: not found - left alone"); g_inviteShownAt = 0; } return; }
    if (!gone) { gone = GetTickCount64(); return; }
    if (GetTickCount64() - gone < 1500) return;   // YES clears g_inviter: give it a moment
    Log("invite of %hs declined", g_inviter); WriteText(L"decline.txt", g_inviter); g_inviter[0] = 0;
    g_inviteShownAt = 0; seen = false; gone = 0;
}
void __fastcall HookedAcceptInvite(void*, void*) { if (g_inviter[0]) { Log("invite of %hs accepted", g_inviter); WriteText(L"accept.txt", g_inviter); g_inviter[0] = 0; } }
void InviteCame() {
    char from[32];
    if (!ReadText(L"invited.txt", from, sizeof(from), true) || !from[0]) return;
    from[strcspn(from, "\r\n ")] = 0;
    strcpy_s(g_inviter, from);
    static wchar_t name[32]; size_t n = 0; mbstowcs_s(&n, name, from, 31);
    FString who{ name, static_cast<int32_t>(wcslen(name)) + 1, static_cast<int32_t>(wcslen(name)) + 1 };
    uint8_t result[0x100] = {};   // an empty search result, as the game makes one (VA 0x140899315): the callee destroys it
    *reinterpret_cast<uintptr_t*>(result) = 0x142BAA3D0 + g_slide; *reinterpret_cast<uintptr_t*>(result + 0x28) = 0x142BAA3C8 + g_slide;
    *reinterpret_cast<int32_t*>(result + 0x78) = -1; *reinterpret_cast<int32_t*>(result + 0xB0) = 0x270F;
    Log("invite from %hs", from);
    reinterpret_cast<void(__fastcall*)(void*, FString*, void*)>(0x140801220 + g_slide)(g_partyHud, &who, result);
    g_inviteShownAt = GetTickCount64();
}
// LEAVE PARTY (vtable +0x2c8). The party is the launcher's; the game's own session (always just us) stays: leaving that for real loses it for good
// without Steam (no party data after it, 2026-12-08). The others go from the list on the menu's next timer and not right here: the Custom Match lobby
// closes itself when the party is gone, and the caller then closes "it" again, which would be the menu (a blank screen).
bool g_leaveSoon = false;
ULONGLONG g_quietUntil = 0;   // the launcher needs a moment to leave: what room.txt says until then is from before
void __fastcall HookedLeaveParty(void* service) {
    if (!g_roomSize) { reinterpret_cast<void(__fastcall*)(void*)>(0x140470F00 + g_slide)(service); return; }
    Log("leave party");
    WriteText(L"leave.txt", "leave");
    g_leaveSoon = true; g_quietUntil = GetTickCount64() + 4000;
}
// "Is the player the party's leader?" (vtable +0x268): not in someone else's party. START MATCH and PLAY are then greyed out.
bool g_guest = false, g_playing = false;
bool __fastcall HookedIsLeader(void* service) {
    if (g_guest && !g_playing && g_roomSize) return false;
    return reinterpret_cast<bool(__fastcall*)(void*)>(0x140470A90 + g_slide)(service);
}
// The X on someone in the party (UPartyMemberItemWidget::OnLeaveClicked; whose it is: the id at +0x2A8): the launcher removes them.
constexpr uintptr_t kLeaveClicked = 0x140776EF0, kLeaveClickedJump = 0x1408994D5;
void __fastcall HookedLeaveClicked(uint8_t* widget) {
    auto* id = *reinterpret_cast<FakeId**>(widget + 0x2A8);
    for (int i = 0; i < g_friendCount; ++i) if (&g_friends[i].id == id) { Log("remove from party: %hs", g_friends[i].name); WriteText(L"kick.txt", g_friends[i].name); return; }
    reinterpret_cast<void(__fastcall*)(void*)>(kLeaveClicked + g_slide)(widget);
}
void HookSlot(uintptr_t va, uintptr_t expect, void* to, const char* what) {
    auto* slot = reinterpret_cast<uintptr_t*>(va + g_slide);
    if (*slot != expect + g_slide) { Log("%hs: slot %p unexpected - not hooking", what, (void*)va); return; }
    DWORD old; VirtualProtect(slot, sizeof(*slot), PAGE_READWRITE, &old); *slot = reinterpret_cast<uintptr_t>(to); VirtualProtect(slot, sizeof(*slot), old, &old);
}
void HookFriends() {
    for (uintptr_t vt : { 0x142BDABB0, 0x142BDAFD8 }) {
        HookSlot(vt + 0x2D8, 0x140470930, reinterpret_cast<void*>(&HookedInviteFriend), "invite friend");
        HookSlot(vt + 0x268, 0x140470A90, reinterpret_cast<void*>(&HookedIsLeader), "is leader");
        HookSlot(vt + 0x2C8, 0x140470F00, reinterpret_cast<void*>(&HookedLeaveParty), "leave party");
        HookSlot(vt + 0x2E0, 0x14046D630, reinterpret_cast<void*>(&HookedAcceptInvite), "accept invite");
    }
    HookSlot(0x142BDABB0 + 0x2C0, 0x14046B8F0, reinterpret_cast<void*>(&HookedIdFromHex), "id from hex");
    auto* jump = reinterpret_cast<uint8_t*>(kLeaveClickedJump + g_slide);
    void* stub = MakeJumpStubNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), reinterpret_cast<void*>(&HookedLeaveClicked));
    if (stub && jump[0] == 0xE9 && reinterpret_cast<uintptr_t>(jump) + 5 + *reinterpret_cast<int32_t*>(jump + 1) == kLeaveClicked + g_slide) {
        DWORD old; VirtualProtect(jump, 5, PAGE_EXECUTE_READWRITE, &old);
        *reinterpret_cast<int32_t*>(jump + 1) = static_cast<int32_t>(reinterpret_cast<int64_t>(stub) - (reinterpret_cast<int64_t>(jump) + 5));
        VirtualProtect(jump, 5, old, &old); FlushInstructionCache(GetCurrentProcess(), jump, 5);
    } else Log("party X: not hooking");
    HookSlot(0x142BDAFD8 + 0x2C0, 0x1404697D0, reinterpret_cast<void*>(&HookedIdFromHex), "id from hex");   // the Steam one, which this is
}

// Custom Match opened or left (AMainMenuHUD's current HUD state is, or is no longer, UHUDStateCustomMatchLobby): <QLLog>/screen.txt for the launcher.
uint8_t* CustomLobbyState() {   // the menu's current HUD state, when it is UHUDStateCustomMatchLobby
    void* states = reinterpret_cast<void*(__fastcall*)(void*)>(0x14030BE60 + g_slide)(g_partyHud);
    auto* state = states ? reinterpret_cast<uint8_t*(__fastcall*)(void*)>(0x14030BE40 + g_slide)(states) : nullptr;
    if (!state) return nullptr;
    auto* cls = reinterpret_cast<uint8_t*(__fastcall*)()>(0x1408902A0 + g_slide)();   // IsA
    auto* mine = *reinterpret_cast<uint8_t**>(state + 0x10);
    const int depth = *reinterpret_cast<int32_t*>(cls + 0x38);
    return depth <= *reinterpret_cast<int32_t*>(mine + 0x38) && (*reinterpret_cast<uint8_t***>(mine + 0x30))[depth] == cls + 0x30 ? state : nullptr;
}
void ScreenChanged() {
    static int last = -1;
    const int custom = CustomLobbyState() ? 1 : 0;
    if (custom == last) return;
    last = custom;
    WriteText(L"screen.txt", custom ? "custom" : "menu");
}
// The Custom Match settings (UWidgetContainerLobbyMatchSettings, from the lobby state: VA 0x140796180). The original game sent the host's to the
// others through its beacons (ATWOnlineBeaconClient::Client_ReplicateLobbySetting, VA 0x1407A86E0), which this has none of: the host's game writes
// them to <QLLog>/rules.txt ("<field> <value>" lines), the launcher passes them on, and the others' room.txt brings them as "rule <field> <value>".
// Fields 0-9 (ELobbyReplicableField): option rows at these offsets (selected index +0x258, options +0x230 of 0x28 bytes, key FString +0x18),
// and 8, the loop length slider (+0x268, read with USlider::GetValue). The setter (VA 0x14084EE70) takes the field and the value as text, and frees it.
constexpr int kRuleRow[10] = { 0x260, 0x270, 0x278, 0x280, 0x288, 0x298, 0x2A0, 0x2A8, 0, 0x290 };
char g_rule[10][64]; bool g_ruleSet[10];
bool RuleNow(uint8_t* s, int field, char* out, size_t cap) {
    out[0] = 0;
    // 8, the loop length slider (+0x268), is a Blueprint widget around the engine's slider: its value is not read here yet
    // (USlider::GetValue VA 0x1416EA520 on +0x268 gives 0). Not sent, so the friend's slider keeps its own; the match uses the host's.
    if (field == 8) return false;
    auto* row = *reinterpret_cast<uint8_t**>(s + kRuleRow[field]);
    if (!row || !Readable(row + 0x230, 0x30)) return false;
    const int idx = *reinterpret_cast<int32_t*>(row + 0x258), n = *reinterpret_cast<int32_t*>(row + 0x238);
    auto* options = *reinterpret_cast<uint8_t**>(row + 0x230);
    if (idx < 0 || idx >= n || n > 64 || !Readable(options + idx * 0x28, 0x28)) return false;
    const auto* key = reinterpret_cast<const FString*>(options + idx * 0x28 + 0x18);
    if (!key->Data || key->Num < 1 || key->Num > 64 || !Readable(key->Data, key->Num * 2)) return false;
    size_t i = 0;
    for (; i + 1 < cap && i < static_cast<size_t>(key->Num - 1); ++i) out[i] = key->Data[i] > 32 && key->Data[i] < 127 ? static_cast<char>(key->Data[i]) : '_';
    out[i] = 0;
    return true;
}
void LobbyRules() {
    static bool wasOpen = false; static char sent[700] = ""; static ULONGLONG sentAt = 0; static char applied[10][64];
    uint8_t* state = CustomLobbyState();
    uint8_t* s = state ? reinterpret_cast<uint8_t*(__fastcall*)(void*)>(0x140796180 + g_slide)(state) : nullptr;
    if (!s || !Readable(s + 0x260, 0x104)) { wasOpen = false; return; }
    if (!wasOpen) { wasOpen = true; memset(applied, 0, sizeof(applied)); sent[0] = 0; }
    if (!g_guest) {   // the host: what it shows now, to the launcher (again every few seconds, in case one went missing)
        char text[700] = "", v[64];
        for (int f = 0; f < 10; ++f) if (RuleNow(s, f, v, sizeof(v)) && v[0]) { char line[80]; sprintf_s(line, "%s%d %s", text[0] ? "\n" : "", f, v); strcat_s(text, line); }
        if (strcmp(text, sent) != 0 || GetTickCount64() - sentAt > 3000) { if (strcmp(text, sent) != 0) Log("rules: %s", text); strcpy_s(sent, text); sentAt = GetTickCount64(); WriteText(L"rules.txt", text); }
        return;
    }
    static ULONGLONG at[10];
    for (int f = 0; f < 10; ++f) {   // a guest: the host's, whenever this game shows something else (at most every 2 s, so it never fights)
        char v[64];
        if (!g_ruleSet[f] || (RuleNow(s, f, v, sizeof(v)) && strcmp(v, g_rule[f]) == 0)) continue;
        if (strcmp(applied[f], g_rule[f]) == 0 && GetTickCount64() - at[f] < 2000) continue;
        strcpy_s(applied[f], g_rule[f]); at[f] = GetTickCount64();
        FString value{}; SetFString(&value, g_rule[f]);
        Log("rule %d: %s -> %s", f, v, g_rule[f]);
        reinterpret_cast<void(__fastcall*)(void*, int32_t, FString*)>(0x14084EE70 + g_slide)(s, f, &value);
    }
}
void RoomChanged() {
    static char last[1024] = "";
    static wchar_t file[MAX_PATH] = L"";
    if (!file[0]) { wchar_t dir[MAX_PATH] = L""; ReadArg(L"-QLLog=", dir, MAX_PATH); if (!dir[0]) return; swprintf_s(file, L"%ls\\room.txt", dir); }
    char text[1024] = ""; FILE* f = nullptr;
    if (!_wfopen_s(&f, file, L"rb") && f) { text[fread(text, 1, sizeof(text) - 1, f)] = 0; fclose(f); }
    auto* service = *reinterpret_cast<uint8_t**>(static_cast<uint8_t*>(g_gameInstance) + kOnlineServiceOffset);
    if (service && !reinterpret_cast<void*(__fastcall*)(void*)>(kLocalPlayer + g_slide)(service)) {   // its session is gone: a new one
        static ULONGLONG made = 0;
        if (GetTickCount64() - made > 5000) { made = GetTickCount64(); CreateParty("it was lost"); }
        return;
    }
    if (g_leaveSoon) {
        g_leaveSoon = false; g_roomSize = 0;
        last[0] = 1; last[1] = 0;   // look at room.txt again, once the launcher has left
        auto* list = service ? reinterpret_cast<PartyArray*>(service + 0xE8) : nullptr;
        PartyArray alone{};
        if (list && list->Data && list->Num > 0 && list->Num <= 16)
            for (int32_t i = 0; i < list->Num; ++i) if (list->Data[i].member && !IsOurs(list->Data[i].member)) AddMember(&alone, list->Data[i].member);
        if (alone.Num) HookedPartyData(service, &alone);
        return;
    }
    if (GetTickCount64() < g_quietUntil) return;
    auto* now = service ? reinterpret_cast<PartyArray*>(service + 0xE8) : nullptr;
    if (!now || now->Num < 1 || now->Num > 16 || !now->Data || !*reinterpret_cast<void**>(service + 0xD8)) return;   // no party yet: later
    bool there = false;
    for (int32_t i = 0; i < now->Num; ++i) there |= now->Data[i].member && IsOurs(now->Data[i].member);
    if (strcmp(text, last) == 0 && (there || !g_roomSize)) return;   // (a new party, after a match, has none of them)
    strcpy_s(last, text);
    g_roomSize = 0;
    memset(g_ruleSet, 0, sizeof(g_ruleSet));
    char* next = nullptr;
    for (char* line = strtok_s(text, "\r\n", &next); line; line = strtok_s(nullptr, "\r\n", &next)) {
        char id[48], name[32], face[16] = ""; int team;
        if (sscanf_s(line, "me %d", &team) == 1) { g_mySeat = team; continue; }
        if (sscanf_s(line, "guest %d", &team) == 1) { g_guest = team != 0; continue; }
        if (strncmp(line, "rule ", 5) == 0) {
            int f = -1; char v[64] = "";
            if (sscanf_s(line + 5, "%d %63s", &f, v, 64) == 2 && f >= 0 && f < 10) { strcpy_s(g_rule[f], v); g_ruleSet[f] = true; }
            continue;
        }
        if (sscanf_s(line, "follow %d", &team) == 1) {   // the party's leader is in Custom Match (1) or left it (0): this player goes along
            static int following = 0;
            if (team != following) { following = team; Log("follow: %d", team); reinterpret_cast<void(__fastcall*)(void*, bool)>(0x140815C50 + g_slide)(g_partyHud, team != 0); }
            continue;
        }
        if (g_roomSize >= 4 || sscanf_s(line, "%47s %31s %d %15s", id, 48, name, 32, &team, face, 16) < 3 || strlen(id) != 36) continue;
        Person(id, name, face);
        Roommate& r = g_room[g_roomSize++];
        strcpy_s(r.id, id); strcpy_s(r.name, name); r.team = team;
        char* h = r.hex; h[0] = '5'; h[1] = '1'; h[2] = '4'; h[3] = 'C'; h += 4;
        for (const char* p = id; *p; ++p) if (*p != '-') *h++ = static_cast<char>(toupper(*p));
        *h = 0;
    }
    PartyArray real{};   // the game's own members; the hook adds the room's. UpdatePartyData frees the list
    for (int32_t i = 0; i < now->Num; ++i) if (now->Data[i].member && !IsOurs(now->Data[i].member)) AddMember(&real, now->Data[i].member);
    Log("room: %d others", g_roomSize);
    HookedPartyData(service, &real);
}
void CALLBACK PlayWhenAsked(HWND, UINT, UINT_PTR, DWORD) {
    if (g_partyHud && g_menuWorld && World() == g_menuWorld) {
        RoomChanged();
        if (auto* service = *reinterpret_cast<uint8_t**>(static_cast<uint8_t*>(g_gameInstance) + kOnlineServiceOffset)) FriendsChanged(service);
        InviteCame();
        InviteDeclined();
        ScreenChanged();
        LobbyRules();
        char stop[8];
        if (ReadText(L"stop.txt", stop, sizeof(stop), true)) { Log("the leader stopped searching"); reinterpret_cast<void(__fastcall*)(void*)>(0x140808240 + g_slide)(g_partyHud); }
    }
    static wchar_t file[MAX_PATH] = L"";
    if (!file[0]) { wchar_t dir[MAX_PATH] = L""; ReadArg(L"-QLLog=", dir, MAX_PATH); if (!dir[0]) return; swprintf_s(file, L"%ls\\play.txt", dir); DeleteFileW(file); return; }   // (one from before this game)
    if (GetFileAttributesW(file) == INVALID_FILE_ATTRIBUTES) return;
    // Its text may name the queue (ETWMatchQueueType: 1 CasualSingles, 2 CasualDoubles, 3 CasualDoublesWithParty, 4 RankedSingles,
    // 5 RankedDoubles, 6 RankedDoublesWithParty); anything else ("play", "go") is 1, as before.
    int queue = 1;
    { FILE* f = nullptr; char t[8] = ""; if (!_wfopen_s(&f, file, L"rb") && f) { t[fread(t, 1, sizeof(t) - 1, f)] = 0; fclose(f); } if (t[0] >= '1' && t[0] <= '6' && (t[1] == 0 || t[1] == '\r' || t[1] == '\n')) queue = t[0] - '0'; }
    DeleteFileW(file);
    if (!g_partyHud || !g_menuWorld || World() != g_menuWorld) { Log("room started: not in the menu"); return; }
    Log("room started: PLAY (queue %d)", queue);
    g_playing = true;   // (going along with the leader)
    reinterpret_cast<void(__fastcall*)(void*, uint8_t)>(kHudStartQueue + g_slide)(g_partyHud, static_cast<uint8_t>(queue));
    g_playing = false;
}

void __fastcall HookedHudAfterLogin(void* hud, bool ok, void* msg) {
    reinterpret_cast<HudAfterLoginFn>(kHudAfterLogin + g_slide)(hud, ok, msg);
    if (ok) {
        g_menuWorld = World();
        static bool watching = false;
        if (!watching) { watching = true; SetTimer(nullptr, 0, 500, PlayWhenAsked); }
    }
    if (!ok || hud == g_partyHud) return;
    g_partyHud = hud;
    CreateParty("menu");
    if (g_autoPlay) { g_autoPlay = false; g_autoHud = hud; SetTimer(nullptr, 0, 8000, AutoPlay); }
}

void* MakeJumpStubNear(uintptr_t moduleBase, void* target) {
    SYSTEM_INFO si; GetSystemInfo(&si);
    for (uintptr_t a = (moduleBase + 0x5000000) & ~uintptr_t(0xFFFF); a < moduleBase + 0x70000000; a += si.dwAllocationGranularity) {
        auto* p = static_cast<uint8_t*>(VirtualAlloc(reinterpret_cast<void*>(a), 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE));
        if (!p) continue;
        const uint8_t jmp[6] = { 0xFF, 0x25, 0, 0, 0, 0 };   // jmp qword ptr [rip+0]
        memcpy(p, jmp, 6);
        *reinterpret_cast<void**>(p + 6) = target;
        return p;
    }
    return nullptr;
}

void RedirectCall(uintptr_t siteVa, uintptr_t expectTargetVa, void* stub) {
    auto* p = reinterpret_cast<uint8_t*>(siteVa + g_slide);
    int32_t rel = *reinterpret_cast<int32_t*>(p + 1);
    if (p[0] != 0xE8 || reinterpret_cast<uintptr_t>(p) + 5 + rel != expectTargetVa + g_slide) { Log("call site %p: unexpected bytes - not redirecting", (void*)siteVa); return; }
    int64_t newRel = reinterpret_cast<int64_t>(stub) - (reinterpret_cast<int64_t>(p) + 5);
    if (newRel != static_cast<int32_t>(newRel)) { Log("call site %p: stub %p too far from %p", (void*)siteVa, stub, (void*)p); return; }
    DWORD old; VirtualProtect(p, 5, PAGE_EXECUTE_READWRITE, &old);
    *reinterpret_cast<int32_t*>(p + 1) = static_cast<int32_t>(newRel);
    VirtualProtect(p, 5, old, &old); FlushInstructionCache(GetCurrentProcess(), p, 5);
    Log("call site %p redirected", (void*)siteVa);
}

// Server only (-QLServer): this build always has a local player (a real dedicated server has none). It is
// not in any match team (TeamID -1) and spawning it crashes the server in
// ATimeWatchGameMode::InitializeConnectingPlayers (VA 0x14086e650). The per-player loop only skips
// PlayerID -1; a code cave adds "TeamID ([rsp+0x44]) == -1 -> skip this player (VA 0x14086ebf4)".
constexpr uintptr_t kSpawnCheck = 0x14086E856;   // cmp ecx,-1 ; je 0x14086e995   (9 bytes)
const uint8_t kSpawnCheckOrig[9] = { 0x83, 0xF9, 0xFF, 0x0F, 0x84, 0x36, 0x01, 0x00, 0x00 };
constexpr uintptr_t kSpawnPlayerIdMinus1 = 0x14086E995, kSpawnSkip = 0x14086EBF4, kSpawnContinue = 0x14086E85F;

uint8_t* AllocNear(uintptr_t moduleBase, size_t size) {
    SYSTEM_INFO si; GetSystemInfo(&si);
    for (uintptr_t a = (moduleBase + 0x5000000) & ~uintptr_t(0xFFFF); a < moduleBase + 0x70000000; a += si.dwAllocationGranularity)
        if (auto* p = static_cast<uint8_t*>(VirtualAlloc(reinterpret_cast<void*>(a), size, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE))) return p;
    return nullptr;
}

void PutRel32(uint8_t* at, uintptr_t target) { *reinterpret_cast<int32_t*>(at) = static_cast<int32_t>(static_cast<int64_t>(target) - reinterpret_cast<int64_t>(at + 4)); }

void SkipTeamlessPlayers() {
    auto* site = reinterpret_cast<uint8_t*>(kSpawnCheck + g_slide);
    if (memcmp(site, kSpawnCheckOrig, sizeof(kSpawnCheckOrig)) != 0) { Log("spawn check: unexpected bytes - not patching"); return; }
    uint8_t* cave = AllocNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), 64);
    if (!cave) { Log("spawn check: no memory near module"); return; }
    uint8_t* c = cave;
    *c++ = 0x83; *c++ = 0xF9; *c++ = 0xFF;                                   // cmp ecx,-1
    *c++ = 0x0F; *c++ = 0x84; PutRel32(c, kSpawnPlayerIdMinus1 + g_slide); c += 4; // je original target
    *c++ = 0x83; *c++ = 0x7C; *c++ = 0x24; *c++ = 0x44; *c++ = 0xFF;          // cmp dword ptr [rsp+0x44],-1
    *c++ = 0x0F; *c++ = 0x84; PutRel32(c, kSpawnSkip + g_slide); c += 4;      // je skip this player
    *c++ = 0xE9; PutRel32(c, kSpawnContinue + g_slide); c += 4;               // jmp back
    DWORD old; VirtualProtect(site, 9, PAGE_EXECUTE_READWRITE, &old);
    site[0] = 0xE9; PutRel32(site + 1, reinterpret_cast<uintptr_t>(cave));
    memset(site + 5, 0x90, 4);
    VirtualProtect(site, 9, old, &old); FlushInstructionCache(GetCurrentProcess(), site, 9);
    Log("spawn check: players without a team are skipped (cave %p)", cave);
}

// TAB (the playbook): its info panel looks the player's character up in the abilities table and uses the entry without checking it was
// found (null read at VA 0x14082F616, crash 2026-12-07). Not found: hide the panel (VA 0x14082F753), as the game does when abilities are off.
void PlaybookWithoutAbility() {
    constexpr uintptr_t kSite = 0x14082F5F9, kFound = 0x14082F5FE, kHide = 0x14082F753;
    const uint8_t orig[5] = { 0x83, 0xF8, 0xFF, 0x74, 0x16 };   // cmp eax,-1 ; je
    auto* site = reinterpret_cast<uint8_t*>(kSite + g_slide);
    if (memcmp(site, orig, sizeof(orig)) != 0) { Log("playbook: unexpected bytes - not patching"); return; }
    uint8_t* cave = AllocNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), 64);
    if (!cave) { Log("playbook: no memory near module"); return; }
    uint8_t* c = cave;
    *c++ = 0x83; *c++ = 0xF8; *c++ = 0xFF;                              // cmp eax,-1
    *c++ = 0x0F; *c++ = 0x84; PutRel32(c, kHide + g_slide); c += 4;     // je hide
    *c++ = 0xE9; PutRel32(c, kFound + g_slide); c += 4;                 // jmp back
    DWORD old; VirtualProtect(site, 5, PAGE_EXECUTE_READWRITE, &old);
    site[0] = 0xE9; PutRel32(site + 1, reinterpret_cast<uintptr_t>(cave));
    VirtualProtect(site, 5, old, &old); FlushInstructionCache(GetCurrentProcess(), site, 5);
    Log("playbook: a character without an ability entry no longer crashes it");
}

// Match settings for a host: -QLTeam= players per team, -QLClones=, -QLGoal= points to win, -QLLoop= seconds, -QLHealth= (0 normal, 1 none,
// 2 refilling), -QLHealing= (0 instant, 1 over time, 2 area), -QLWeapons= (1 may change), -QLOvertime= (0 normal, 1 reset clones, 2 reset
// everything), -QLAbilities= 0/1, -QLRematch= 0/1. Without them the map's own defaults count (Museum Day: 2 vs 2, so a 1 vs 1 never
// started, 2026-12-07). Every read of the match descriptor (UTimeWatchGameInstance, VA 0x14076D1A0) goes through here; players get the
// host's descriptor by replication. FMatchDescriptor: +0x08 FMatchSettings (offsets below are inside it), +0x48 match type.
constexpr uintptr_t kGetDescriptor = 0x14076D1A0;
constexpr uintptr_t kDescriptorCalls[] = { 0x140757AA4, 0x14076C82F, 0x14076C8BE, 0x14076DCCF, 0x14077AE3F, 0x1407929C2, 0x1408115B3, 0x140865D6E };
struct MatchSetting { const wchar_t* key; int offset; char kind; double lo, hi; double value; bool set; };
MatchSetting g_settings[] = {
    { L"-QLTeam=", 0x20, 'i', 1, 2 }, { L"-QLClones=", 0x24, 'i', 1, 3 }, { L"-QLGoal=", 0x28, 'i', 1, 20 }, { L"-QLLoop=", 0x2C, 'f', 5, 60 },
    { L"-QLRematch=", 0x30, 'b', 0, 1 }, { L"-QLHealth=", 0x33, 'b', 0, 2 }, { L"-QLHealing=", 0x34, 'b', 0, 2 }, { L"-QLWeapons=", 0x35, 'b', 0, 1 },
    { L"-QLOvertime=", 0x36, 'b', 0, 2 }, { L"-QLAbilities=", 0x39, 'b', 0, 1 },
};

void* __fastcall HookedGetDescriptor(void* gameInstance, uint8_t* out) {
    void* r = reinterpret_cast<void*(__fastcall*)(void*, uint8_t*)>(kGetDescriptor + g_slide)(gameInstance, out);
    uint8_t* s = out + 8;
    for (const auto& m : g_settings) {
        if (!m.set) continue;
        if (m.kind == 'i') *reinterpret_cast<int32_t*>(s + m.offset) = static_cast<int32_t>(m.value);
        else if (m.kind == 'f') *reinterpret_cast<float*>(s + m.offset) = static_cast<float>(m.value);
        else s[m.offset] = static_cast<uint8_t>(m.value);
    }
    return r;
}

void MatchSettings() {
    bool any = false;
    for (auto& m : g_settings) {
        wchar_t v[16] = L"";
        ReadArg(m.key, v, 16);
        if (!v[0]) continue;
        m.value = _wtof(v);
        m.set = m.value >= m.lo && m.value <= m.hi;
        Log("match setting %ls%ls%hs", m.key, v, m.set ? "" : " (not allowed, ignored)");
        any |= m.set;
    }
    if (!any) return;
    void* stub = MakeJumpStubNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), reinterpret_cast<void*>(&HookedGetDescriptor));
    if (!stub) { Log("match settings: no memory near module"); return; }
    for (uintptr_t site : kDescriptorCalls) RedirectCall(site, kGetDescriptor, stub);
}

// End of a match: the host looks every player up in our reply by their account id, which it does not know ("UserObject not found for
// userId = ", 2026-12-07). An empty id is looked up as "player0", "player1"... instead (backend/server.js finishMatch).
constexpr uintptr_t kTryGetObject = 0x140A3F400, kResultLookup = 0x14087170F;
int g_resultIndex = 0;
bool __fastcall HookedResultLookup(void* json, const FString* key, void* out) {
    static wchar_t who[16]; swprintf_s(who, L"player%d", g_resultIndex++);   // player0 = the host, player1 = the first who joined, ...
    const FString anyone{ who, static_cast<int32_t>(wcslen(who)) + 1, static_cast<int32_t>(wcslen(who)) + 1 };
    const bool empty = !key || !key->Data || key->Num <= 1;
    return reinterpret_cast<bool(__fastcall*)(void*, const FString*, void*)>(kTryGetObject + g_slide)(json, empty ? &anyone : key, out);
}

// The same function (ATimeWatchGameMode::MatchResultUpdateCompleted) makes an empty JSON object and a reader on our reply, and then this build
// never reads the one into the other, so nobody is ever found. Both go through the same small engine function right after they are made
// (VA 0x1402D2C80, first argument: the local shared pointer): note the object, and once the reader is there, read it in
// (FJsonSerializer::Deserialize, VA 0x140388970).
constexpr uintptr_t kSharedFromThis = 0x1402D2C80, kResultObjectMade = 0x1408714AD, kResultReaderMade = 0x140871519, kDeserialize = 0x140388970;
using SharedFromThisFn = void(__fastcall*)(void*, void*, void*);
void* g_resultObject = nullptr;
void __fastcall HookedResultObject(void* ptr, void* a, void* b) {
    reinterpret_cast<SharedFromThisFn>(kSharedFromThis + g_slide)(ptr, a, b);
    g_resultObject = ptr;
}
void __fastcall HookedResultReader(void* ptr, void* a, void* b) {
    reinterpret_cast<SharedFromThisFn>(kSharedFromThis + g_slide)(ptr, a, b);
    if (!g_resultObject) return;
    const bool ok = reinterpret_cast<bool(__fastcall*)(void*, void*, int)>(kDeserialize + g_slide)(ptr, g_resultObject, 0);
    g_resultObject = nullptr;
    g_resultIndex = 0;
    Log("match result: reply read %hs", ok ? "ok" : "FAILED");
}

void NamesAndResults() {
    const uintptr_t module = reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr));
    void* object = MakeJumpStubNear(module, reinterpret_cast<void*>(&HookedResultObject));
    void* reader = MakeJumpStubNear(module, reinterpret_cast<void*>(&HookedResultReader));
    if (object && reader) {
        RedirectCall(kResultObjectMade, kSharedFromThis, object);
        RedirectCall(kResultReaderMade, kSharedFromThis, reader);
    }
    if (void* stub = MakeJumpStubNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), reinterpret_cast<void*>(&HookedResultLookup)))
        RedirectCall(kResultLookup, kTryGetObject, stub);
}

// ---- A match server's players and commands (-QLServer) ----
// <QLLog>/players.txt, written by the agent: one "name team accountId" per line. When the game asks which team a player is on
// (ATimeWatchGameModeBase::GetPlayerTeamID, VA 0x1407B52D0: game mode, controller), a listed player gets that team and account id
// (PlayerState+0x340, otherwise empty: results without ids). Anyone else gets team -1: not spawned (SkipTeamlessPlayers).
constexpr uintptr_t kGetTeam = 0x1407B52D0, kGetPlace = 0x1407B5EB0, kGetPlaceCall = 0x14086E849, kArrayAlloc = 0x1402DCB50;
constexpr uintptr_t kGetTeamCalls[] = { 0x1407B5F7C, 0x1407B6686, 0x14086E83A };
wchar_t g_serverDir[MAX_PATH] = L"";

bool Readable(const void* p, size_t n) {
    MEMORY_BASIC_INFORMATION m;
    return reinterpret_cast<uintptr_t>(p) > 0x10000 && VirtualQuery(p, &m, sizeof(m)) && m.State == MEM_COMMIT && !(m.Protect & (PAGE_NOACCESS | PAGE_GUARD))
        && reinterpret_cast<uintptr_t>(p) + n <= reinterpret_cast<uintptr_t>(m.BaseAddress) + m.RegionSize;
}

// The listed player's team, and in *place their place in that team; -1 = not listed, -2 = there is no list.
// A new FString holding text (the engine's own allocator, so the engine can free it).
void SetFString(FString* out, const char* text) {
    const int n = static_cast<int>(strlen(text)) + 1;
    if (out->Data && out->Max >= n && Readable(out->Data, n * 2)) {   // fits: no new memory (this runs many times a second)
        for (int i = 0; i < n; ++i) const_cast<wchar_t*>(out->Data)[i] = static_cast<wchar_t>(text[i]);
        out->Num = n;
        return;
    }
    FString made{ nullptr, n, 0 };
    reinterpret_cast<void(__fastcall*)(FString*, int, int)>(kArrayAlloc + g_slide)(&made, n, 0);
    if (!made.Data) return;
    for (int i = 0; i < n; ++i) const_cast<wchar_t*>(made.Data)[i] = static_cast<wchar_t>(text[i]);
    *out = made;
}
bool SameText(const FString* a, const char* b) {
    if (!a->Data || a->Num != static_cast<int>(strlen(b)) + 1 || !Readable(a->Data, a->Num * 2)) return false;
    for (int i = 0; i < a->Num; ++i) if (a->Data[i] != static_cast<wchar_t>(b[i])) return false;
    return true;
}

// The character a player picked (their launcher reads it from their game): the server never hears it (the game sends it only to the old
// "server lobby"), so it is put into their player state here, as AServerLobbyGameMode::OnCustomizationValidated (VA 0x140773380) does:
// PlayerState+0x3A0 character SKU, +0x3B0 style SKU, +0x400 changes counter, then the refresh at VA 0x140778490.
constexpr uintptr_t kCustomizationChanged = 0x140778490;
uint8_t* g_refreshed[64]; int g_refreshedCount = 0;   // player states whose refresh already ran
void ApplyLook(uint8_t* state, const char* character, const char* style, const char* name) {
    auto* ch = reinterpret_cast<FString*>(state + 0x3A0);
    auto* st = reinterpret_cast<FString*>(state + 0x3B0);
    if (strncmp(character, "timewatch.items.char.", 21) != 0 || strncmp(style, "timewatch.items.style.", 22) != 0) return;
    if (SameText(ch, character) && SameText(st, style)) return;
    SetFString(ch, character); SetFString(st, style);
    for (int i = 0; i < g_refreshedCount; ++i) if (g_refreshed[i] == state) return;
    g_refreshed[g_refreshedCount++ % 64] = state;
    ++*reinterpret_cast<int32_t*>(state + 0x400);
    reinterpret_cast<void(__fastcall*)(uint8_t*)>(kCustomizationChanged + g_slide)(state);
    // that refresh can copy the server's own character back in: set it again (what gets replicated is what is there now)
    if (!SameText(ch, character)) SetFString(ch, character);
    if (!SameText(st, style)) SetFString(st, style);
    Log("player %hs: %hs / %hs", name, character, style);
}

int FindPlayer(uint8_t* controller, int* place) {
    uint8_t* state = *reinterpret_cast<uint8_t**>(controller + 0x220);
    wchar_t path[MAX_PATH]; swprintf_s(path, L"%s\\players.txt", g_serverDir);
    FILE* f = nullptr;
    if (!state || _wfopen_s(&f, path, L"r") || !f) return -2;
    if (!Readable(state + 0x228, 0x2D8)) { fclose(f); Log("player state %p not readable yet", state); return -2; }   // past its end lies unmapped memory: the scan below crashed the server (12-08)
    int team = -1; char line[400], name[32], id[64], character[96], style[96]; int t, count[2] = {};
    while (team < 0 && fgets(line, sizeof(line), f)) {
        character[0] = style[0] = 0;
        if (sscanf_s(line, "%31s %d %63s %95s %95s", name, 32, &t, id, 64, character, 96, style, 96) < 3) continue;
        wchar_t w[32]; size_t len = 0; mbstowcs_s(&len, w, name, 31);   // len counts the terminator
        for (int o = 0x228; o < 0x500; o += 8) {                        // the player's name: an FString somewhere in the player state
            const auto* str = reinterpret_cast<const FString*>(state + o);
            if (!Readable(str, sizeof(FString))) break;
            if (o == 0x340 || str->Num != static_cast<int>(len) || str->Max < str->Num || str->Max > 256 || !Readable(str->Data, len * 2)) continue;
            if (_wcsnicmp(str->Data, w, len) == 0) { team = t; break; }
        }
        if (team < 0) { if (t == 0 || t == 1) ++count[t]; continue; }
        *place = team <= 1 ? count[team] : 0;
        auto* user = reinterpret_cast<FString*>(state + 0x340);
        if (user->Num <= 1) { SetFString(user, id); Log("player %hs: team %d", name, team); }
        if (character[0] && style[0]) ApplyLook(state, character, style, name);
    }
    fclose(f);
    return team;
}
// When characters spawn, the server fills every player state with ITS OWN saved character (VA 0x140768DA0, "the customization": the
// player state, an output copy). Afterwards the listed player's pick is put back, in both.
constexpr uintptr_t kGetCustomization = 0x140768DA0;
constexpr uintptr_t kGetCustomizationCalls[] = { 0x14075CA60, 0x1407B946C, 0x1407C335A, 0x1407DD261, 0x1407DD329, 0x1408496BB, 0x14084AB57, 0x140881868 };
bool LookOf(uint8_t* state, char* character, char* style, char* who) {
    wchar_t path[MAX_PATH]; swprintf_s(path, L"%s\\players.txt", g_serverDir);
    FILE* f = nullptr;
    if (!state || !Readable(state + 0x228, 0x300) || _wfopen_s(&f, path, L"r") || !f) return false;
    char line[400], id[64]; int t; bool found = false;
    while (!found && fgets(line, sizeof(line), f)) {
        character[0] = style[0] = 0;
        if (sscanf_s(line, "%31s %d %63s %95s %95s", who, 32, &t, id, 64, character, 96, style, 96) < 5) continue;
        wchar_t w[32]; size_t len = 0; mbstowcs_s(&len, w, who, 31);
        for (int o = 0x228; o < 0x500 && !found; o += 8) {
            const auto* str = reinterpret_cast<const FString*>(state + o);
            if (!Readable(str, sizeof(FString))) break;
            if (o == 0x340 || o == 0x3A0 || o == 0x3B0 || str->Num != static_cast<int>(len) || str->Max < str->Num || str->Max > 256 || !Readable(str->Data, len * 2)) continue;
            found = _wcsnicmp(str->Data, w, len) == 0;
        }
    }
    fclose(f);
    return found;
}
uint8_t* __fastcall HookedGetCustomization(uint8_t* state, uint8_t* out) {
    auto* r = reinterpret_cast<uint8_t*(__fastcall*)(uint8_t*, uint8_t*)>(kGetCustomization + g_slide)(state, out);
    // putting the pick back runs the game's refresh, which comes here again: only the outer call does it
    static thread_local bool busy = false;
    if (busy) return r;
    struct Busy { Busy() { busy = true; } ~Busy() { busy = false; } } guard;
    char character[96], style[96], who[32];
    if (LookOf(state, character, style, who)) {
        ApplyLook(state, character, style, who);
        if (r && Readable(r, 0x20)) {
            if (!SameText(reinterpret_cast<FString*>(r), character)) SetFString(reinterpret_cast<FString*>(r), character);
            if (!SameText(reinterpret_cast<FString*>(r + 0x10), style)) SetFString(reinterpret_cast<FString*>(r + 0x10), style);
        }
    }
    return r;
}

using PlayerNumberFn = int(__fastcall*)(void*, uint8_t*);
int __fastcall HookedGetTeam(void* mode, uint8_t* controller) {
    int place = 0; const int team = FindPlayer(controller, &place);
    return team == -2 ? reinterpret_cast<PlayerNumberFn>(kGetTeam + g_slide)(mode, controller) : team;
}
int __fastcall HookedGetPlace(void* mode, uint8_t* controller) {   // ATimeWatchGameModeBase::GetPlayerTeamPlayerID
    int place = -1; const int team = FindPlayer(controller, &place);
    return team == -2 ? reinterpret_cast<PlayerNumberFn>(kGetPlace + g_slide)(mode, controller) : place;
}

// <QLLog>/cmd.txt: "end <winning team>", "forfeit <team>" or "leave 0" (everyone goes to their menu: AGameModeBase::ReturnToMainMenuHost, vtable +0x6D0). Run on the game thread, then deleted.
// ATimeWatchGameMode::EndGame(EEndGameReason) VA 0x1407ADD80: 1 = MatchComplete (the higher score wins), 2 = Forfeit (team at +0x3F4).
DWORD g_gameThread = 0;
HHOOK g_cmdHook = nullptr;
volatile LONG g_cmdReady = 0;

void RunCommand() {
    wchar_t path[MAX_PATH]; swprintf_s(path, L"%s\\cmd.txt", g_serverDir);
    FILE* f = nullptr; char what[16] = ""; int team = -1;
    if (_wfopen_s(&f, path, L"r") || !f) return;
    const int got = fscanf_s(f, "%15s %d", what, 16, &team);
    fclose(f); DeleteFileW(path);
    if (got != 2 || team < 0 || team > 1 || !g_gameInstance) return;
    auto* vt = *reinterpret_cast<uintptr_t**>(g_gameInstance);
    auto* world = reinterpret_cast<uint8_t*(__fastcall*)(void*)>(vt[0x150 / 8])(g_gameInstance);
    if (!world) return;
    auto* mode = *reinterpret_cast<uint8_t**>(world + 0x128);
    auto* state = *reinterpret_cast<uint8_t**>(world + 0x130);
    constexpr uintptr_t kEndGame = 0x1407ADD80, kReturnToMenu = 0x141B4DEC0;
    if (strcmp(what, "leave") == 0) {
        if (!mode || (*reinterpret_cast<uintptr_t**>(mode))[0x6D0 / 8] != kReturnToMenu + g_slide) { Log("command leave: no match"); return; }
        Log("command leave");
        reinterpret_cast<void(__fastcall*)(void*)>(kReturnToMenu + g_slide)(mode);
        return;
    }
    if (!mode || !state || (*reinterpret_cast<uintptr_t**>(mode))[0x920 / 8] != kEndGame + g_slide) { Log("command %hs: no match running", what); return; }
    const bool forfeit = strcmp(what, "forfeit") == 0;
    if (forfeit) *reinterpret_cast<int32_t*>(mode + 0x3F4) = team;
    else {
        int32_t* score = *reinterpret_cast<int32_t**>(state + 0x598);
        if (*reinterpret_cast<int32_t*>(state + 0x5A0) != 2 || !Readable(score, 8)) { Log("command: no score"); return; }
        if (score[team] <= score[1 - team]) score[team] = score[1 - team] + 1;
    }
    Log("command %hs %d", what, team);
    reinterpret_cast<void(__fastcall*)(void*, int)>(kEndGame + g_slide)(mode, forfeit ? 2 : 1);
}

LRESULT CALLBACK CommandHook(int code, WPARAM w, LPARAM l) {
    if (code >= 0 && InterlockedExchange(&g_cmdReady, 0)) RunCommand();
    return CallNextHookEx(g_cmdHook, code, w, l);
}

DWORD WINAPI WatchCommands(LPVOID) {
    wchar_t path[MAX_PATH]; swprintf_s(path, L"%s\\cmd.txt", g_serverDir);
    for (;; Sleep(300)) {
        if (!g_gameThread || GetFileAttributesW(path) == INVALID_FILE_ATTRIBUTES) continue;
        if (!g_cmdHook) g_cmdHook = SetWindowsHookExW(WH_GETMESSAGE, CommandHook, nullptr, g_gameThread);
        InterlockedExchange(&g_cmdReady, 1);
        PostThreadMessageW(g_gameThread, WM_NULL, 0, 0);
    }
}

void MatchServer() {
    ReadArg(L"-QLLog=", g_serverDir, MAX_PATH);
    if (!g_serverDir[0]) return;
    if (void* stub = MakeJumpStubNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), reinterpret_cast<void*>(&HookedGetTeam)))
        for (uintptr_t site : kGetTeamCalls) RedirectCall(site, kGetTeam, stub);
    if (void* stub = MakeJumpStubNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), reinterpret_cast<void*>(&HookedGetPlace)))
        RedirectCall(kGetPlaceCall, kGetPlace, stub);
    if (void* stub = MakeJumpStubNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), reinterpret_cast<void*>(&HookedGetCustomization)))
        for (uintptr_t site : kGetCustomizationCalls) RedirectCall(site, kGetCustomization, stub);
    if (HANDLE t = CreateThread(nullptr, 0, WatchCommands, nullptr, 0, nullptr)) CloseHandle(t);
}

// -QLHidden (the host, test copies): this copy's windows are never shown, not even for a moment. The game still draws and still takes
// the keys sent to its window. Every import of ShowWindow / SetWindowPos in the exe goes through these.
using ShowWindowFn = BOOL(WINAPI*)(HWND, int);
using SetWindowPosFn = BOOL(WINAPI*)(HWND, HWND, int, int, int, int, UINT);
BOOL WINAPI HiddenShowWindow(HWND h, int) { return ShowWindow(h, SW_HIDE); }
BOOL WINAPI HiddenSetWindowPos(HWND h, HWND after, int x, int y, int w, int t, UINT f) { return SetWindowPos(h, after, x, y, w, t, (f & ~SWP_SHOWWINDOW) | SWP_NOACTIVATE); }
BOOL WINAPI HiddenSetForeground(HWND) { return TRUE; }
BOOL WINAPI HiddenAnimate(HWND, DWORD, DWORD) { return TRUE; }
// ...and it never takes the mouse, the keyboard or the focus away from the copy that is being played (2026-12-07: control lost mid-match when
// a hidden copy started).
HWND WINAPI HiddenSetFocus(HWND) { return nullptr; }
HWND WINAPI HiddenSetActive(HWND) { return nullptr; }
HWND WINAPI HiddenSetCapture(HWND) { return nullptr; }
BOOL WINAPI HiddenReleaseCapture() { return TRUE; }
BOOL WINAPI HiddenBringToTop(HWND) { return TRUE; }
BOOL WINAPI HiddenClipCursor(const RECT*) { return TRUE; }
BOOL WINAPI HiddenSetCursorPos(int, int) { return TRUE; }
BOOL WINAPI HiddenRawInput(PCRAWINPUTDEVICE, UINT, UINT) { return TRUE; }

int PatchImport(const char* fn, void* to) {
    auto* base = reinterpret_cast<uint8_t*>(GetModuleHandleW(nullptr));
    auto* nt = reinterpret_cast<IMAGE_NT_HEADERS*>(base + reinterpret_cast<IMAGE_DOS_HEADER*>(base)->e_lfanew);
    auto& dir = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
    int n = 0;
    for (auto* d = reinterpret_cast<IMAGE_IMPORT_DESCRIPTOR*>(base + dir.VirtualAddress); dir.Size && d->Name; ++d) {
        if (!d->OriginalFirstThunk) continue;
        auto* names = reinterpret_cast<IMAGE_THUNK_DATA*>(base + d->OriginalFirstThunk);
        auto* slots = reinterpret_cast<IMAGE_THUNK_DATA*>(base + d->FirstThunk);
        for (; names->u1.AddressOfData; ++names, ++slots) {
            if (IMAGE_SNAP_BY_ORDINAL(names->u1.Ordinal)) continue;
            if (strcmp(reinterpret_cast<IMAGE_IMPORT_BY_NAME*>(base + names->u1.AddressOfData)->Name, fn) != 0) continue;
            DWORD old; VirtualProtect(&slots->u1.Function, sizeof(void*), PAGE_READWRITE, &old);
            slots->u1.Function = reinterpret_cast<ULONGLONG>(to);
            VirtualProtect(&slots->u1.Function, sizeof(void*), old, &old); ++n;
        }
    }
    return n;
}

void NeverShow() {
    int n = PatchImport("ShowWindow", reinterpret_cast<void*>(&HiddenShowWindow));
    n += PatchImport("SetWindowPos", reinterpret_cast<void*>(&HiddenSetWindowPos));
    n += PatchImport("SetForegroundWindow", reinterpret_cast<void*>(&HiddenSetForeground));
    n += PatchImport("AnimateWindow", reinterpret_cast<void*>(&HiddenAnimate));
    n += PatchImport("SetFocus", reinterpret_cast<void*>(&HiddenSetFocus));
    n += PatchImport("SetActiveWindow", reinterpret_cast<void*>(&HiddenSetActive));
    n += PatchImport("SetCapture", reinterpret_cast<void*>(&HiddenSetCapture));
    n += PatchImport("ReleaseCapture", reinterpret_cast<void*>(&HiddenReleaseCapture));
    n += PatchImport("BringWindowToTop", reinterpret_cast<void*>(&HiddenBringToTop));
    n += PatchImport("ClipCursor", reinterpret_cast<void*>(&HiddenClipCursor));
    n += PatchImport("SetCursorPos", reinterpret_cast<void*>(&HiddenSetCursorPos));
    n += PatchImport("RegisterRawInputDevices", reinterpret_cast<void*>(&HiddenRawInput));
    Log("hidden: %d window calls redirected", n);
}

DWORD WINAPI Install(LPVOID) {
    if (wcsstr(GetCommandLineW(), L"-QLHidden")) NeverShow();
    g_isServer = wcsstr(GetCommandLineW(), L"-QLServer") != nullptr;
    g_autoPlay = wcsstr(GetCommandLineW(), L"-QLAutoPlay") != nullptr;
    if (g_isServer) {
        SkipTeamlessPlayers();
        MatchServer();
        // No local player -> no GameViewport; UGameEngine would still try to put it into the window on the
        // first frame (call at VA 0x141b23bee -> 0x141b11060) and crash. A dedicated server never does this.
        const uint8_t createViewportCall[5] = { 0xE8, 0x6D, 0xD4, 0xFE, 0xFF };
        PatchCode(0x141B23BEE, createViewportCall, sizeof(createViewportCall), "server: skip game viewport window");
        // ...and the whole block around it, which hands that window to Slate (crash on the first frame): its jz (VA 0x141B23BD5) always jumps.
        auto* jz = reinterpret_cast<uint8_t*>(0x141B23BD5 + g_slide);
        if (jz[0] == 0x0F && jz[1] == 0x84 && *reinterpret_cast<uint32_t*>(jz + 2) == 0x127) {
            DWORD was; VirtualProtect(jz, 2, PAGE_EXECUTE_READWRITE, &was); jz[0] = 0x90; jz[1] = 0xE9;
            VirtualProtect(jz, 2, was, &was); FlushInstructionCache(GetCurrentProcess(), jz, 2); Log("server: no window for Slate");
        } else Log("server: window block has unexpected bytes - not patching");
        // Nothing on screen: CreateWidget (VA 0x1416DBED0) answers "no widget" (crashed when the first character spawned).
        auto* cw = reinterpret_cast<uint8_t*>(0x1416DBED0 + g_slide); DWORD cwWas;
        VirtualProtect(cw, 3, PAGE_EXECUTE_READWRITE, &cwWas); cw[0] = 0x31; cw[1] = 0xC0; cw[2] = 0xC3;   // xor eax,eax ; ret
        VirtualProtect(cw, 3, cwWas, &cwWas); FlushInstructionCache(GetCurrentProcess(), cw, 3); Log("server: no widgets");
        // "Is this the local player's?" (VA 0x1407BB480): never, on a server. It took the first player for it, and crashed once nobody was left.
        auto* lp = reinterpret_cast<uint8_t*>(0x1407BB480 + g_slide);
        VirtualProtect(lp, 3, PAGE_EXECUTE_READWRITE, &cwWas); lp[0] = 0x31; lp[1] = 0xC0; lp[2] = 0xC3;
        VirtualProtect(lp, 3, cwWas, &cwWas); FlushInstructionCache(GetCurrentProcess(), lp, 3);
    }
    PlaybookWithoutAbility();
    MatchSettings();
    // Custom Match lobby: START MATCH needs both teams full. The computer player waits on the host instead of in the lobby, so a
    // team with too few players is fine (jg to "NOT ENOUGH PLAYERS", VA 0x1408246F9). Too many is still refused.
    const uint8_t notEnough[2] = { 0x7F, 0x51 };
    PatchCode(0x1408246F9, notEnough, sizeof(notEnough), "custom match: start with an empty team");
    // End of a match: the host reports the result through a backend object at GameInstance+0x1a8 that this build never creates
    // (null: crash right after "EndGame, MatchComplete", 2026-12-07). Use its logged-in one at +0x1a0.
    constexpr uintptr_t kMatchResult[] = { 0x14087B983, 0x14087BA8E };
    for (uintptr_t va : kMatchResult) {
        auto* p = reinterpret_cast<uint8_t*>(va + g_slide);
        if (p[0] != 0x49 || p[1] != 0x8B || *reinterpret_cast<uint32_t*>(p + 3) != 0x1A8) { Log("match result %p: unexpected bytes - not patching", (void*)va); continue; }
        DWORD was; VirtualProtect(p, 7, PAGE_EXECUTE_READWRITE, &was); *reinterpret_cast<uint32_t*>(p + 3) = 0x1A0;
        VirtualProtect(p, 7, was, &was); FlushInstructionCache(GetCurrentProcess(), p, 7); Log("match result %p: patched", (void*)va);
    }
    if (void* stub = MakeJumpStubNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), reinterpret_cast<void*>(&HookedHudAfterLogin)))
        for (uintptr_t site : kHudCallSites) RedirectCall(site, kHudAfterLogin, stub);
    else Log("could not place jump stub near the game module");
    if (void* stub = MakeJumpStubNear(reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)), reinterpret_cast<void*>(&HookedStartMatchmaking)))
        RedirectCall(kStartMatchmakingCall, kStartMatchmaking, stub);
    auto* slot = reinterpret_cast<uintptr_t*>(kInitVtableSlot + g_slide);
    const uintptr_t expected = kInitFunc + g_slide;
    // wait until the loader has applied relocations to the vtable (we may be loaded very early)
    for (int i = 0; i < 2000 && *slot != expected; ++i) Sleep(5);
    if (*slot != expected) { Log("vtable slot has %p, expected %p - wrong game version? not hooking", (void*)*slot, (void*)expected); return 0; }
    g_origInit = reinterpret_cast<InitFn>(*slot);
    DWORD old;
    VirtualProtect(slot, sizeof(*slot), PAGE_READWRITE, &old);
    *slot = reinterpret_cast<uintptr_t>(&HookedInit);
    VirtualProtect(slot, sizeof(*slot), old, &old);
    if (!g_isServer) { HookOnlineService(); HookFriends(); }
    NamesAndResults();
    Log("hooked UTimeWatchGameInstance::Init, user '%ls'", g_user);
    return 0;
}

}  // namespace

BOOL APIENTRY DllMain(HMODULE mod, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(mod);
        g_slide = reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr)) - kImageBase;
        ReadArg(L"-QLUser=", g_user, 64);
        ReadArg(L"-QLPass=", g_pass, 64);
        wchar_t logDir[MAX_PATH] = L"";
        ReadArg(L"-QLLog=", logDir, MAX_PATH);
        if (logDir[0]) swprintf_s(g_logPath, L"%s\\QLClient.log", logDir);
        Log("QLClient loaded, exe slide %p", (void*)g_slide);
        if (HANDLE t = CreateThread(nullptr, 0, Install, nullptr, 0, nullptr)) CloseHandle(t);
    }
    return TRUE;
}
