// What this Mac's apps play, for the remote desktop: recorded beside the picture, which the driver
// gives without sound. It writes the driver's frames (`frames.ts`) to its output, each the sound of 20 ms
// as an Opus packet, and an empty one where it falls quiet: silence costs the phone nothing. It ends
// with its input. macOS asks for no permission of its own: "Screen & System Audio Recording" is one.
import AVFAudio
import CoreGraphics
import CoreMedia
import Foundation
import ScreenCaptureKit

/// `KIND.sound` of `frames.ts`.
private let kind: UInt8 = 13
private let rate = 48_000.0
private let packetFrames: AVAudioFrameCount = 960
private let bitRate = 96_000
/// Under this nobody hears anything (-80 dB): some apps play a noise that small for ever.
private let audible: Float = 0.0001
/// How many quiet packets still go out: a pause between two words is no end.
private let quietPackets = 25
/// How often in a row a capture that macOS ended begins anew: another display does that.
private let mostBeginnings = 5

private func end(_ why: String) -> Never {
	FileHandle.standardError.write(Data((why + "\n").utf8))
	exit(1)
}

private func write(_ packet: Data) {
	var frame = Data(capacity: packet.count + 9)
	withUnsafeBytes(of: UInt32(packet.count + 5).littleEndian) { frame.append(contentsOf: $0) }
	frame.append(kind)
	frame.append(contentsOf: [0, 0, 0, 0])
	frame.append(packet)
	frame.withUnsafeBytes { bytes in
		var at = 0
		while at < bytes.count {
			let written = Darwin.write(STDOUT_FILENO, bytes.baseAddress! + at, bytes.count - at)
			if written < 0, errno == EINTR { continue }
			// Nobody reads any more.
			if written <= 0 { exit(0) }
			at += written
		}
	}
}

private func screenLocked() -> Bool {
	guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return true }
	return (session["CGSSessionScreenIsLocked"] as? Bool ?? false) || !(session["kCGSSessionOnConsoleKey"] as? Bool ?? true)
}

/// Makes packets of the sound; used on one queue.
private final class Packets {
	private let sound = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
	private let opus: AVAudioFormat
	private let converter: AVAudioConverter
	/// The packet that fills up.
	private var next: AVAudioPCMBuffer
	private var quiet = quietPackets
	private var count = 0
	private var isLocked = screenLocked()

	init() {
		var description = AudioStreamBasicDescription(
			mSampleRate: rate, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0,
			mFramesPerPacket: packetFrames, mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
		guard let opus = AVAudioFormat(streamDescription: &description),
			let converter = AVAudioConverter(from: sound, to: opus)
		else { end("this macOS makes no Opus") }
		converter.bitRate = bitRate
		self.opus = opus
		self.converter = converter
		next = AVAudioPCMBuffer(pcmFormat: sound, frameCapacity: packetFrames)!
	}

	func add(_ buffer: AVAudioPCMBuffer) {
		guard let from = buffer.floatChannelData, let to = next.floatChannelData else { return }
		// Two channels, or one for both.
		let right = buffer.format.channelCount > 1 ? 1 : 0
		var at: AVAudioFrameCount = 0
		while at < buffer.frameLength {
			let part = min(buffer.frameLength - at, packetFrames - next.frameLength)
			for (channel, source) in [0, right].enumerated() {
				(to[channel] + Int(next.frameLength)).update(from: from[source] + Int(at), count: Int(part))
			}
			next.frameLength += part
			at += part
			if next.frameLength == packetFrames { finish() }
		}
	}

	private func finish() {
		count += 1
		// The extension ends this program when the screen is locked. Should it not, nothing goes out either.
		if count % 25 == 0 { isLocked = screenLocked() }
		defer { next = AVAudioPCMBuffer(pcmFormat: sound, frameCapacity: packetFrames)! }
		let wasQuiet = quiet >= quietPackets
		quiet = isLocked ? quietPackets : isAudible(next) ? 0 : quiet + 1
		if quiet >= quietPackets {
			if !wasQuiet { write(Data()) }
			return
		}
		let packet = AVAudioCompressedBuffer(format: opus, packetCapacity: 1, maximumPacketSize: converter.maximumOutputPacketSize)
		var given: AVAudioPCMBuffer? = next
		var failure: NSError?
		let status = converter.convert(to: packet, error: &failure) { _, state in
			defer { given = nil }
			state.pointee = given == nil ? .noDataNow : .haveData
			return given
		}
		if status == .error { end("the sound could not be encoded: \(failure?.localizedDescription ?? "")") }
		if packet.byteLength > 0 { write(Data(bytes: packet.data, count: Int(packet.byteLength))) }
	}

	private func isAudible(_ buffer: AVAudioPCMBuffer) -> Bool {
		(0..<2).contains { channel in
			UnsafeBufferPointer(start: buffer.floatChannelData![channel], count: Int(buffer.frameLength)).contains { abs($0) > audible }
		}
	}
}

private final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
	private let queue = DispatchQueue(label: "sound", qos: .userInteractive)
	private let packets = Packets()
	private var stream: SCStream?
	private var beginnings = 0

	func start() {
		beginnings += 1
		Task {
			do {
				let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
				guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first
				else { return again("this Mac has no display now") }
				let configuration = SCStreamConfiguration()
				configuration.capturesAudio = true
				configuration.sampleRate = Int(rate)
				configuration.channelCount = 2
				// There is no sound without a picture: the smallest and rarest, which nobody takes.
				configuration.width = 2
				configuration.height = 2
				configuration.minimumFrameInterval = CMTime(value: 10, timescale: 1)
				let stream = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration, delegate: self)
				try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
				queue.sync { self.stream = stream }
				try await stream.startCapture()
			} catch {
				failed(error)
			}
		}
	}

	func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
		guard type == .audio, let format = sample.formatDescription else { return }
		beginnings = 0
		try? sample.withAudioBufferList { list, _ in
			let buffer = AVAudioPCMBuffer(pcmFormat: AVAudioFormat(cmAudioFormatDescription: format), bufferListNoCopy: list.unsafePointer)
			if let buffer { packets.add(buffer) }
		}
	}

	func stream(_ stream: SCStream, didStopWithError error: Error) { failed(error) }

	private func failed(_ error: Error) {
		let error = error as NSError
		let final = [SCStreamError.userStopped, .userDeclined, .missingEntitlements].map(\.rawValue)
		if error.domain == SCStreamErrorDomain, final.contains(error.code) { end(error.localizedDescription) }
		again(error.localizedDescription)
	}

	private func again(_ why: String) {
		queue.asyncAfter(deadline: .now() + 1) { [self] in
			if beginnings >= mostBeginnings { end(why) }
			start()
		}
	}
}

signal(SIGPIPE, SIG_IGN)
// A program without a window has no connection to the screen's server until it asks for something there.
_ = CGMainDisplayID()
Thread.detachNewThread {
	var byte: UInt8 = 0
	while read(STDIN_FILENO, &byte, 1) > 0 {}
	exit(0)
}
private let recorder = Recorder()
recorder.start()
RunLoop.main.run()
