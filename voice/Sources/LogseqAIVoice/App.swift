import AppKit
import AVFoundation
import Carbon.HIToolbox

/// The menu bar icon and the hotkey. ⌥Space: hold to talk, or tap to start and tap again to stop.
/// A Carbon hotkey needs no Accessibility permission.
final class VoiceApp: NSObject, NSApplicationDelegate {
  private enum State { case idle, listening, working }

  /// Held longer than this, letting go ends it. Shorter is a tap, which keeps listening.
  private static let holdSeconds = 0.4
  private static let speakKey = "readRepliesAloud"

  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
  private let line = NSMenuItem(title: "", action: nil, keyEquivalent: "")
  private let speakItem = NSMenuItem(title: "Read replies aloud", action: #selector(toggleSpeak), keyEquivalent: "")
  private let listener = Listener()
  private let voice = AVSpeechSynthesizer()
  private var state = State.idle
  private var pressedAt = Date()
  private var starting: Task<Void, Error>?
  private var hotKey: EventHotKeyRef?

  private var speaks: Bool {
    get { UserDefaults.standard.bool(forKey: Self.speakKey) }
    set { UserDefaults.standard.set(newValue, forKey: Self.speakKey) }
  }

  func applicationDidFinishLaunching(_: Notification) {
    let menu = NSMenu()
    line.isEnabled = false
    speakItem.target = self
    speakItem.state = speaks ? .on : .off
    menu.addItem(line)
    menu.addItem(.separator())
    menu.addItem(speakItem)
    menu.addItem(NSMenuItem(title: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
    item.menu = menu
    show(.idle, "Hold ⌥Space to talk, or tap it to start and stop")
    if !registerHotKey() { show(.idle, "⌥Space is taken by another app") }
  }

  @objc private func toggleSpeak() {
    speaks.toggle()
    speakItem.state = speaks ? .on : .off
  }

  private func show(_ next: State, _ message: String) {
    state = next
    line.title = message
    let symbol = next == .listening ? "mic.fill" : next == .working ? "ellipsis" : "mic"
    item.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: message)
  }

  private func registerHotKey() -> Bool {
    var types = [
      EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
      EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
    ]
    let me = Unmanaged.passUnretained(self).toOpaque()
    let handler: EventHandlerUPP = { _, event, context in
      guard let event, let context else { return noErr }
      let app = Unmanaged<VoiceApp>.fromOpaque(context).takeUnretainedValue()
      if GetEventKind(event) == UInt32(kEventHotKeyPressed) { app.pressed() } else { app.released() }
      return noErr
    }
    InstallEventHandler(GetEventDispatcherTarget(), handler, types.count, &types, me, nil)
    let id = EventHotKeyID(signature: OSType(0x4C53_4149), id: 1) // "LSAI"
    return RegisterEventHotKey(UInt32(kVK_Space), UInt32(optionKey), id, GetEventDispatcherTarget(), 0, &hotKey) == noErr
  }

  private func pressed() {
    switch state {
    case .idle:
      pressedAt = Date()
      begin()
    case .listening:
      end()
    case .working:
      NSSound(named: "Basso")?.play()
    }
  }

  private func released() {
    if state == .listening, Date().timeIntervalSince(pressedAt) > Self.holdSeconds { end() }
  }

  private func begin() {
    show(.listening, "Listening…")
    NSSound(named: "Tink")?.play()
    starting = Task { @MainActor in
      do {
        try await listener.startMicrophone()
      } catch {
        fail(error)
        throw error
      }
    }
  }

  private func end() {
    show(.working, "Working…")
    NSSound(named: "Pop")?.play()
    Task { @MainActor in
      do {
        try await starting?.value
        let text = try await listener.stopMicrophone()
        guard !text.isEmpty else { return show(.idle, "Didn't catch that") }
        let reply = try await Bridge.load().say(text)
        show(.idle, "Hold ⌥Space to talk, or tap it to start and stop")
        if speaks, !reply.isEmpty { voice.speak(AVSpeechUtterance(string: reply)) }
      } catch {
        fail(error)
      }
    }
  }

  private func fail(_ error: Error) {
    NSSound(named: "Basso")?.play()
    show(.idle, error.localizedDescription)
  }
}
