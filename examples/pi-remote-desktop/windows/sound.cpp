// Windows loopback audio for /desktop. Only the extension starts this process, while a viewer listens.
#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <wtsapi32.h>
#include <wrl/client.h>
#include "packets.h"

#include <cstdio>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>

using Microsoft::WRL::ComPtr;

namespace {
using audio::channels;
using audio::rate;

struct Failure : std::runtime_error {
    HRESULT code;
    Failure(const char* message, HRESULT code) : std::runtime_error(message), code(code) {}
};

void check(HRESULT hr, const char* what) {
    if (FAILED(hr)) throw Failure(what, hr);
}

void writeBytes(const BYTE* bytes, uint32_t size) {
    while (size) {
        DWORD written = 0;
        if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), bytes, size, &written, nullptr) || !written) {
            throw std::runtime_error("Cannot write to the audio pipe");
        }
        bytes += written;
        size -= written;
    }
}

// A secure desktop (including UAC) or unknown session state must not leak audio.
bool unlocked() {
    WTSINFOEXW* info = nullptr;
    DWORD bytes = 0;
    if (!WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTSSessionInfoEx,
                                     reinterpret_cast<LPWSTR*>(&info), &bytes)) return false;
    const bool active = bytes >= sizeof(*info) && info->Level == 1 &&
        info->Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_UNLOCK &&
        info->Data.WTSInfoExLevel1.SessionState == WTSActive;
    WTSFreeMemory(info);
    if (!active) return false;
    HDESK desktop = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
    if (!desktop) return false;
    WCHAR name[64];
    const bool normal = GetUserObjectInformationW(desktop, UOI_NAME, name, sizeof(name), &bytes)
        && _wcsicmp(name, L"Default") == 0;
    CloseDesktop(desktop);
    return normal;
}

ComPtr<IMMDevice> output(IMMDeviceEnumerator* devices) {
    ComPtr<IMMDevice> device;
    check(devices->GetDefaultAudioEndpoint(eRender, eConsole, &device), "No default audio output");
    return device;
}

std::wstring deviceId(IMMDevice* device) {
    LPWSTR id = nullptr;
    check(device->GetId(&id), "Cannot identify the audio output");
    std::wstring result(id);
    CoTaskMemFree(id);
    return result;
}

// Return when the default device changes. Reconnecting drops the old endpoint and its pending audio.
void capture(IMMDeviceEnumerator* devices) {
    auto device = output(devices);
    const auto id = deviceId(device.Get());
    ComPtr<IAudioClient> client;
    check(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &client), "Cannot open audio output");
    WAVEFORMATEX format{WAVE_FORMAT_IEEE_FLOAT, channels, rate, rate * channels * sizeof(float),
                        channels * sizeof(float), 32, 0};
    const DWORD flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                        AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    check(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, &format, nullptr), "Cannot start stereo loopback");
    std::unique_ptr<void, decltype(&CloseHandle)> ready(CreateEventW(nullptr, FALSE, FALSE, nullptr), CloseHandle);
    if (!ready) throw std::runtime_error("Cannot create audio event");
    check(client->SetEventHandle(ready.get()), "Cannot receive audio events");
    ComPtr<IAudioCaptureClient> stream;
    check(client->GetService(IID_PPV_ARGS(&stream)), "Cannot open loopback stream");
    audio::Packets packets(writeBytes);
    check(client->Start(), "Cannot start audio capture");
    ULONGLONG nextSession = 0;
    ULONGLONG nextDevice = 0;
    for (;;) {
        const auto wait = WaitForSingleObject(ready.get(), 100);
        if (wait == WAIT_FAILED) throw std::runtime_error("Audio wait failed");
        const auto now = GetTickCount64();
        if (now >= nextSession) {
            // Drop pending audio without reporting a device failure during a lock or UAC prompt.
            if (!unlocked()) {
                client->Stop();
                return;
            }
            nextSession = now + 100;
        }
        if (now >= nextDevice) {
            if (deviceId(output(devices).Get()) != id) break;
            nextDevice = now + 500;
        }
        packets.idle(now);
        for (;;) {
            UINT32 count = 0;
            check(stream->GetNextPacketSize(&count), "Cannot query audio packet");
            if (!count) break;
            BYTE* data = nullptr;
            DWORD status = 0;
            check(stream->GetBuffer(&data, &count, &status, nullptr, nullptr), "Cannot read audio packet");
            const bool silent = status & AUDCLNT_BUFFERFLAGS_SILENT;
            packets.append(silent ? nullptr : reinterpret_cast<float*>(data), count * channels, now);
            check(stream->ReleaseBuffer(count), "Cannot release audio packet");
        }
    }
    client->Stop();
    packets.pause();
}

void run() {
    ComPtr<IMMDeviceEnumerator> devices;
    check(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&devices)),
          "Cannot enumerate audio devices");
    for (int retries = 0;;) {
        while (!unlocked()) Sleep(250);
        const auto started = GetTickCount64();
        try {
            capture(devices.Get());
            retries = 0;
        } catch (const Failure& error) {
            // A headset can disappear just before its replacement becomes the default.
            if (GetTickCount64() - started > 2000) retries = 0;
            if ((error.code != AUDCLNT_E_DEVICE_INVALIDATED && error.code != AUDCLNT_E_RESOURCES_INVALIDATED &&
                 error.code != HRESULT_FROM_WIN32(ERROR_NOT_FOUND)) || ++retries > 12) throw;
            Sleep(250);
        }
    }
}
} // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    try {
        // EOF also ends a helper blocked writing to a viewer that has gone away.
        std::thread([] {
            char byte;
            DWORD read;
            while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), &byte, 1, &read, nullptr) && read) {}
            ExitProcess(0);
        }).detach();
        check(CoInitializeEx(nullptr, COINIT_MULTITHREADED), "Cannot initialize COM");
        run();
    } catch (const std::exception& error) {
        char reason[512];
        const auto failure = dynamic_cast<const Failure*>(&error);
        if (failure) snprintf(reason, sizeof(reason), "%s (0x%08lx)\n", error.what(), failure->code);
        else snprintf(reason, sizeof(reason), "%s\n", error.what());
        DWORD written;
        WriteFile(GetStdHandle(STD_ERROR_HANDLE), reason, static_cast<DWORD>(strlen(reason)), &written, nullptr);
        return 1;
    }
    return 0;
}
