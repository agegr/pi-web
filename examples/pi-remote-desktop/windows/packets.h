// Interleaved float PCM in, framed 20 ms Opus packets out. See frames.ts and mac/sound.swift.
#pragma once
#include <opus.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <stdexcept>

namespace audio {
constexpr int rate = 48000;
constexpr int channels = 2;
constexpr int frames = rate / 50;
constexpr int quietPackets = 25;
constexpr int quietMs = quietPackets * 20;

class Packets {
    using Writer = void (*)(const unsigned char*, uint32_t);
    Writer write;
    std::unique_ptr<OpusEncoder, decltype(&opus_encoder_destroy)> encoder{
        opus_encoder_create(rate, channels, OPUS_APPLICATION_AUDIO, nullptr), opus_encoder_destroy};
    std::array<float, frames * channels> samples{};
    size_t filled = 0;
    int quiet = quietPackets;
    uint64_t lastData = 0;

    void send(bool empty) {
        // frames.ts: little-endian length, KIND.sound, stream zero, one Opus packet or a pause.
        unsigned char wire[9 + 4000] = {};
        const int count = empty ? 0 : opus_encode_float(encoder.get(), samples.data(), frames, wire + 9, 4000);
        if (count < 0) throw std::runtime_error(opus_strerror(count));
        uint32_t length = 5 + count;
        memcpy(wire, &length, sizeof(length));
        wire[4] = 13;
        write(wire, 4 + length);
    }

    void finish() {
        filled = 0;
        const bool audible = std::any_of(samples.begin(), samples.end(), [](float s) { return std::abs(s) > 0.0001f; });
        if (audible) quiet = 0;
        else if (quiet == quietPackets) return;
        else ++quiet;
        send(quiet == quietPackets);
    }

public:
    explicit Packets(Writer output) : write(output) {
        if (!encoder || opus_encoder_ctl(encoder.get(), OPUS_SET_BITRATE(96000)) != OPUS_OK)
            throw std::runtime_error("Cannot initialize Opus");
    }

    void append(const float* data, size_t count, uint64_t now) {
        lastData = now;
        while (count) {
            const size_t take = std::min(count, samples.size() - filled);
            if (data) {
                std::copy_n(data, take, samples.data() + filled);
                data += take;
            } else std::fill_n(samples.data() + filled, take, 0.f);
            filled += take;
            count -= take;
            if (filled == samples.size()) finish();
        }
    }

    // Some endpoints stop giving buffers altogether when the last player goes quiet.
    void pause() {
        if (filled) {
            std::fill(samples.begin() + filled, samples.end(), 0.f);
            finish();
        }
        if (quiet < quietPackets) send(true);
        quiet = quietPackets;
    }

    void idle(uint64_t now) {
        if ((filled || quiet < quietPackets) && now - lastData >= quietMs) pause();
    }
};
} // namespace audio
