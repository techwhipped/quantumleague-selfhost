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

void* Portrait() {
    wchar_t f[32] = L"", face[32] = L"bjarne", dir[MAX_PATH] = L"", file[MAX_PATH];
    ReadArg(L"-QLFace=", f, 32); ReadArg(L"-QLLog=", dir, MAX_PATH);
    swprintf_s(file, L"%ls\\Saved\\Config\\WindowsNoEditor\\Game.ini", dir);
    FILE* ini = nullptr; char line[512], sku[32];
    if (dir[0] && !_wfopen_s(&ini, file, L"r") && ini) {
        while (fgets(line, sizeof(line), ini)) if (sscanf_s(line, "ActiveCharacterSKU=timewatch.items.char.%31[a-z0-9_]", sku, 32) == 1) swprintf_s(f, L"%hs", sku);
        fclose(ini);
    }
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
    void* texture = cb && cb->Call ? Portrait() : nullptr;
    if (!texture) return reinterpret_cast<void**(__fastcall*)(void*, void**, void*, Callback*)>(kGetAvatarFunc + g_slide)(self, out, user, cb);
    uint8_t* at = cb->Heap ? cb->Heap : cb->Inline;
    auto vt = *reinterpret_cast<uintptr_t**>(at);
    cb->Call(reinterpret_cast<void*(__fastcall*)(void*)>(vt[1])(at), &texture);
    out[0] = out[1] = nullptr;
    reinterpret_cast<void(__fastcall*)(void*)>(vt[2])(at);   // the callback is ours to destroy, as in the original
    return out;
}

// Leaving the party while the local player is already gone (the game closing) crashed in "update party data" (vtable +0x358): it reads that player.
constexpr uintptr_t kPartyDataSlots[] = { 0x142BDAF08, 0x142BDB330 }, kPartyDataFunc = 0x1404732E0, kLocalPlayer = 0x14046F600;
void __fastcall HookedPartyData(void* self, void* members) {
    if (!reinterpret_cast<void*(__fastcall*)(void*)>(kLocalPlayer + g_slide)(self)) { Log("party data with no local player: skipped"); return; }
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

void __fastcall HookedHudAfterLogin(void* hud, bool ok, void* msg) {
    reinterpret_cast<HudAfterLoginFn>(kHudAfterLogin + g_slide)(hud, ok, msg);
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

// The menus and the Custom Match lobby showed "720066006F00..." (the online id as hex) instead of the player's name. Alone in the party, that
// member is us. The service's UpdatePartyData(TArray<TSharedPtr<member>>): the name is an FString at member+0x38, and the hex is far longer
// than any name, so it is written over it.
constexpr uintptr_t kUpdateParty = 0x1404732E0;
constexpr uintptr_t kUpdatePartySlots[] = { 0x142BDAF08, 0x142BDB330 };
struct PartyArray { uint8_t** Data; int32_t Num, Max; };
void __fastcall HookedUpdateParty(void* service, PartyArray* members) {
    if (members && members->Num == 1 && members->Data && members->Data[0]) {
        auto* name = reinterpret_cast<FString*>(members->Data[0] + 0x38);
        const int32_t n = static_cast<int32_t>(wcslen(g_user)) + 1;
        if (name->Data && name->Num >= n && n > 1 && wcscmp(name->Data, g_user) != 0) {
            memcpy(const_cast<wchar_t*>(name->Data), g_user, n * sizeof(wchar_t));
            name->Num = n;
        }
    }
    reinterpret_cast<void(__fastcall*)(void*, PartyArray*)>(kUpdateParty + g_slide)(service, members);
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
    for (uintptr_t va : kUpdatePartySlots) {
        auto* slot = reinterpret_cast<uintptr_t*>(va + g_slide);
        if (*slot != kUpdateParty + g_slide) { Log("party names: slot %p holds %p - not hooking", (void*)va, (void*)*slot); continue; }
        DWORD old; VirtualProtect(slot, sizeof(*slot), PAGE_READWRITE, &old);
        *slot = reinterpret_cast<uintptr_t>(&HookedUpdateParty);
        VirtualProtect(slot, sizeof(*slot), old, &old);
    }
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
    int team = -1; char line[400], name[32], id[64], character[96], style[96]; int t, count[2] = {};
    while (team < 0 && fgets(line, sizeof(line), f)) {
        character[0] = style[0] = 0;
        if (sscanf_s(line, "%31s %d %63s %95s %95s", name, 32, &t, id, 64, character, 96, style, 96) < 3) continue;
        wchar_t w[32]; size_t len = 0; mbstowcs_s(&len, w, name, 31);   // len counts the terminator
        for (int o = 0x228; o < 0x500; o += 8) {                        // the player's name: an FString somewhere in the player state
            const auto* str = reinterpret_cast<const FString*>(state + o);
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
    if (!g_isServer) HookOnlineService();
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
