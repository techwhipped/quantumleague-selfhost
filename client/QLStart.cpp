// Starts the game with QLClient.dll loaded into it: QLStart.exe <dll> <game exe> [game arguments...]
// Prints the process id. The game's files are not changed. The process is made suspended, LoadLibraryW(dll) is queued on its main thread,
// and it is let go.
#include <windows.h>
#include <cstdio>
#include <string>

static void Add(std::wstring& cmd, const wchar_t* a) {   // the quoting CommandLineToArgvW undoes
    if (!cmd.empty()) cmd += L' ';
    if (*a && !wcspbrk(a, L" \t\"")) { cmd += a; return; }
    cmd += L'"';
    for (;; ++a) {
        size_t n = 0;
        while (*a == L'\\') { ++a; ++n; }
        if (!*a) { cmd.append(n * 2, L'\\'); break; }
        if (*a == L'"') { cmd.append(n * 2 + 1, L'\\'); cmd += L'"'; }
        else { cmd.append(n, L'\\'); cmd += *a; }
    }
    cmd += L'"';
}

int wmain(int argc, wchar_t** argv) {
    if (argc < 3) { fwprintf(stderr, L"usage: QLStart <dll> <game exe> [arguments]\n"); return 2; }
    wchar_t dll[MAX_PATH];
    if (!GetFullPathNameW(argv[1], MAX_PATH, dll, nullptr) || GetFileAttributesW(dll) == INVALID_FILE_ATTRIBUTES) { fwprintf(stderr, L"%s is missing\n", argv[1]); return 3; }
    std::wstring cmd, dir = argv[2];
    for (int i = 2; i < argc; ++i) Add(cmd, argv[i]);
    const size_t slash = dir.find_last_of(L"\\/");
    if (slash != std::wstring::npos) dir.resize(slash);
    STARTUPINFOW si{ sizeof(si) }; PROCESS_INFORMATION pi{};
    if (!CreateProcessW(argv[2], &cmd[0], nullptr, nullptr, FALSE, CREATE_SUSPENDED, nullptr, dir.c_str(), &si, &pi)) { fwprintf(stderr, L"could not start the game (error %lu)\n", GetLastError()); return 4; }
    const size_t bytes = (wcslen(dll) + 1) * sizeof(wchar_t);
    void* mem = VirtualAllocEx(pi.hProcess, nullptr, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    auto* load = reinterpret_cast<PAPCFUNC>(reinterpret_cast<void*>(GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW")));
    if (!mem || !WriteProcessMemory(pi.hProcess, mem, dll, bytes, nullptr) || !QueueUserAPC(load, pi.hThread, reinterpret_cast<ULONG_PTR>(mem))) {
        fwprintf(stderr, L"could not load %s (error %lu)\n", dll, GetLastError()); TerminateProcess(pi.hProcess, 1); return 5;
    }
    ResumeThread(pi.hThread);
    wprintf(L"%lu\n", pi.dwProcessId);
    // QLSTART_WAIT=1 (the Linux launcher): stay until the game closes. Proton ends everything when the program it started ends.
    wchar_t wait[4];
    if (GetEnvironmentVariableW(L"QLSTART_WAIT", wait, 4)) { fflush(stdout); FreeConsole(); WaitForSingleObject(pi.hProcess, INFINITE); }
    return 0;
}
