import Foundation

enum BridgeError: LocalizedError {
  case notSetUp
  case unreachable
  case busy
  case refused(String)
  var errorDescription: String? {
    switch self {
    case .notSetUp: return "Start the bridge once first, so it can write its voice token."
    case .unreachable: return "Can't reach the bridge. Is it running?"
    case .busy: return "Still working on what you said before."
    case .refused(let why): return why
    }
  }
}

/// Talks to the local bridge with the voice token, which can only send what you say.
struct Bridge {
  let url: URL
  let token: String
  /// A card can wait 10 minutes for you, and a turn can run 15.
  private static let timeout: TimeInterval = 20 * 60

  static func load() throws -> Bridge {
    let home = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Application Support/logseq-ai")
    // The same override as the bridge.
    let data = ProcessInfo.processInfo.environment["LOGSEQ_AI_DATA_DIR"].map { URL(fileURLWithPath: $0) } ?? home
    guard let token = try? String(contentsOf: data.appending(path: "secrets/voice-token"), encoding: .utf8) else { throw BridgeError.notSetUp }
    let config = (try? Data(contentsOf: data.appending(path: "config.json"))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    let port = config?["port"] as? Int ?? 47615
    return Bridge(url: URL(string: "http://127.0.0.1:\(port)/v1/voice/utterance")!, token: token.trimmingCharacters(in: .whitespacesAndNewlines))
  }

  /// Sends what you said and waits for the reply.
  func say(_ text: String) async throws -> String {
    var request = URLRequest(url: url, timeoutInterval: Self.timeout)
    request.httpMethod = "POST"
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: ["text": text])
    let (body, response): (Data, URLResponse)
    do {
      (body, response) = try await URLSession.shared.data(for: request)
    } catch {
      throw BridgeError.unreachable
    }
    let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
    switch (response as? HTTPURLResponse)?.statusCode {
    case 200: return json?["reply"] as? String ?? ""
    case 409: throw BridgeError.busy
    default: throw BridgeError.refused(json?["error"] as? String ?? "The bridge refused this.")
    }
  }
}
