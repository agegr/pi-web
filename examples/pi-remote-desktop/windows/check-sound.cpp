// Exercise the real encoder with synthetic samples. No desktop or audio endpoint needed.
#include "packets.h"
#include <cstdio>
#include <cstdlib>

namespace {
int packets = 0;
int pauses = 0;

void require(bool ok, const char* reason) {
    if (!ok) {
        fprintf(stderr, "%s\n", reason);
        exit(1);
    }
}

void receive(const unsigned char* wire, uint32_t size) {
    uint32_t length, stream;
    memcpy(&length, wire, 4);
    memcpy(&stream, wire + 5, 4);
    require(length + 4 == size && wire[4] == 13 && stream == 0, "Invalid audio header");
    if (size == 9) {
        ++pauses;
        return;
    }
    const auto body = wire + 9;
    require(opus_packet_get_nb_samples(body, size - 9, 48000) == 960, "Expected a 20 ms packet");
    require(opus_packet_get_nb_channels(body) == 2, "Expected stereo");
    ++packets;
}
} // namespace

int main() {
    audio::Packets encoder(receive);
    std::array<float, 1920> pcm{};
    pcm.fill(0.00001f);
    encoder.append(pcm.data(), pcm.size(), 0);
    require(!packets && !pauses, "Initial silence must send nothing");
    pcm[99] = 0.4f;
    encoder.append(pcm.data(), 480, 10);
    encoder.append(nullptr, 1440, 20);
    require(packets == 1, "Expected a packet assembled from two buffers");
    encoder.append(nullptr, 24 * pcm.size(), 500);
    require(packets == 25 && !pauses, "Premature pause");
    encoder.append(nullptr, 2 * pcm.size(), 540);
    require(packets == 25 && pauses == 1, "Expected one pause after 25 quiet packets");
    encoder.append(pcm.data(), 480, 600);
    encoder.idle(1099);
    require(packets == 25 && pauses == 1, "Premature idle timeout");
    encoder.idle(1100);
    encoder.idle(1700);
    require(packets == 26 && pauses == 2, "Expected a padded last packet and one pause");
    encoder.append(pcm.data(), pcm.size(), 1800);
    require(packets == 27 && pauses == 2, "Expected sound after silence");
    puts("Checked Windows audio packets");
}
