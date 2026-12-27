// packet.dll for easytier-core.exe, which does not start without one: it links
// to the packet capture library of WinPcap/Npcap for its fake-TCP transport.
// Pi Web's configuration never uses that transport, and Npcap's license does not
// let Pi Web ship the DLL that EasyTier's own zip carries. So each function
// easytier-core imports is here and fails: no adapters, nothing captured.
//
// No C runtime and no entry point (build.cmd). All arguments are ignored; both
// x64 and arm64 pass them in registers or leave the caller to clean the stack.

#define FAILS(name) __declspec(dllexport) void *name(void) { return 0; }

FAILS(PacketAllocatePacket)
FAILS(PacketCloseAdapter)
FAILS(PacketFreePacket)
FAILS(PacketGetAdapterNames)
FAILS(PacketInitPacket)
FAILS(PacketOpenAdapter)
FAILS(PacketReceivePacket)
FAILS(PacketSendPacket)
FAILS(PacketSetBuff)
FAILS(PacketSetHwFilter)
FAILS(PacketSetMinToCopy)
