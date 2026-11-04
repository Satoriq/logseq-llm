// swift-tools-version: 6.0
import PackageDescription

// Apple's frameworks only: no dependencies to download.
let package = Package(
  name: "LogseqAIVoice",
  platforms: [.macOS("26.0")],
  targets: [
    .executableTarget(name: "LogseqAIVoice", swiftSettings: [.swiftLanguageMode(.v5)]),
  ]
)
