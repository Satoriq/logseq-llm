import AVFoundation
import Speech

enum ListenerError: LocalizedError {
  case noFormat
  case noMicrophone
  var errorDescription: String? {
    switch self {
    case .noFormat: return "Speech recognition can't take audio right now."
    case .noMicrophone: return "No access to the microphone. Allow it in System Settings → Privacy & Security → Microphone."
    }
  }
}

/// Speech to text on this Mac. Audio goes straight to Apple's on-device model and is never saved.
/// A file takes the same path as the microphone, so the conversion can be tested without one.
final class Listener {
  private var engine: AVAudioEngine?
  private var analyzer: SpeechAnalyzer?
  private var audio: AsyncStream<AnalyzerInput>.Continuation?
  private var words: Task<String, Error>?
  private var format: AVAudioFormat?

  private func begin() async throws {
    let transcriber = SpeechTranscriber(locale: Locale(identifier: "en-US"), transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { throw ListenerError.noFormat }
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let (stream, audio) = AsyncStream<AnalyzerInput>.makeStream()
    words = Task {
      var text = ""
      for try await result in transcriber.results { text += String(result.text.characters) }
      return text
    }
    try await analyzer.start(inputSequence: stream)
    self.analyzer = analyzer
    self.audio = audio
    self.format = format
  }

  private func finish() async throws -> String {
    audio?.finish()
    try await analyzer?.finalizeAndFinishThroughEndOfInput()
    let text = try await words?.value ?? ""
    analyzer = nil
    audio = nil
    words = nil
    return text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func feed(_ buffer: AVAudioPCMBuffer, through converter: AVAudioConverter) {
    guard let format, let out = Self.convert(buffer, using: converter, to: format) else { return }
    audio?.yield(AnalyzerInput(buffer: out))
  }

  static func convert(_ buffer: AVAudioPCMBuffer, using converter: AVAudioConverter, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
    let frames = Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate
    guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames.rounded(.up)) + 1) else { return nil }
    var given = false
    var error: NSError?
    let status = converter.convert(to: out, error: &error) { _, state in
      if given {
        state.pointee = .noDataNow
        return nil
      }
      given = true
      state.pointee = .haveData
      return buffer
    }
    return status == .error || out.frameLength == 0 ? nil : out
  }

  func startMicrophone() async throws {
    guard await AVCaptureDevice.requestAccess(for: .audio) else { throw ListenerError.noMicrophone }
    try await begin()
    let engine = AVAudioEngine()
    let input = engine.inputNode
    let source = input.outputFormat(forBus: 0)
    guard let format, let converter = AVAudioConverter(from: source, to: format) else { throw ListenerError.noFormat }
    input.installTap(onBus: 0, bufferSize: 4096, format: source) { [weak self] buffer, _ in
      self?.feed(buffer, through: converter)
    }
    engine.prepare()
    try engine.start()
    self.engine = engine
  }

  func stopMicrophone() async throws -> String {
    engine?.inputNode.removeTap(onBus: 0)
    engine?.stop()
    engine = nil
    return try await finish()
  }

  func transcribe(file url: URL) async throws -> String {
    try await begin()
    let file = try AVAudioFile(forReading: url)
    guard let format, let converter = AVAudioConverter(from: file.processingFormat, to: format) else { throw ListenerError.noFormat }
    while file.framePosition < file.length {
      guard let chunk = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 4096) else { break }
      try file.read(into: chunk)
      feed(chunk, through: converter)
    }
    return try await finish()
  }
}
