import AppKit
import Foundation
import Speech

// With no arguments this is the menu bar app. The rest are for testing without a microphone.
let args = CommandLine.arguments.dropFirst()

func fail(_ error: Error) -> Never {
  FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
  exit(1)
}

switch args.first {
case "--transcribe":
  // Prints what a sound file says, through the same code as the microphone.
  do {
    print(try await Listener().transcribe(file: URL(fileURLWithPath: args.dropFirst().first ?? "")))
  } catch {
    fail(error)
  }
case "--say":
  // Sends a sound file to the bridge as if you'd said it, and prints the reply.
  do {
    let text = try await Listener().transcribe(file: URL(fileURLWithPath: args.dropFirst().first ?? ""))
    print("heard: \(text)")
    print("reply: \(try await Bridge.load().say(text))")
  } catch {
    fail(error)
  }
default:
  let app = NSApplication.shared
  let delegate = VoiceApp()
  app.delegate = delegate
  app.setActivationPolicy(.accessory)
  app.run()
}
