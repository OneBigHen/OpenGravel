import Capacitor
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// The ride question read by Apple's on-device model (#534). It runs on the
/// phone, offline and free, on iOS 26 and later with Apple Intelligence on.
/// Everywhere else `isAvailable` answers false and the web app reads the
/// sentence with its own rules. The model only fills in the rider's asks
/// (length, kind of road, when to leave, when to be back); the web app checks
/// every field against the question's own limits and works out the dates.
@objc(OpenGravelRideReaderPlugin)
public final class OpenGravelRideReaderPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OpenGravelRideReaderPlugin"
    public let jsName = "OpenGravelRideReader"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readRide", returnType: CAPPluginReturnPromise),
    ]

    @objc public func isAvailable(_ call: CAPPluginCall) {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            if case .available = SystemLanguageModel.default.availability {
                call.resolve(["available": true])
                return
            }
        }
        #endif
        call.resolve(["available": false])
    }

    @objc public func readRide(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.isEmpty, text.count <= 500 else {
            call.resolve([:])
            return
        }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            Task {
                do {
                    let session = LanguageModelSession(instructions: RideAskWords.instructions)
                    let response = try await session.respond(to: text, generating: RideAskWords.self)
                    call.resolve(response.content.dictionary)
                } catch {
                    // A model that fails leaves the rules' answer as it was.
                    call.resolve([:])
                }
            }
            return
        }
        #endif
        call.resolve([:])
    }
}

#if canImport(FoundationModels)
@available(iOS 26.0, *)
@Generable(description: "What a motorcycle rider asked for when planning a ride")
struct RideAskWords {
    @Guide(description: "How long the rider wants to ride, in minutes. 0 when they did not say.", .range(0...600))
    var minutes: Int

    @Guide(description: "The kind of road: curvy for twisty pavement, mixed for some gravel, dirt for mostly gravel, unsaid when they did not say.", .anyOf(["curvy", "mixed", "dirt", "unsaid"]))
    var taste: String

    @Guide(description: "True only when the rider wants to leave right now.")
    var leaveNow: Bool

    @Guide(description: "When the rider wants to leave, as 24-hour HH:MM, or an empty string when they did not say a time.")
    var leaveClock: String

    @Guide(description: "True when the rider said they leave tomorrow.")
    var leaveTomorrow: Bool

    @Guide(description: "When the rider wants to be back, as 24-hour HH:MM, or an empty string when they did not say.")
    var backClock: String

    @Guide(description: "True when the rider wants to be back by sunset or before dark.")
    var backBySunset: Bool

    @Guide(description: "Stops the rider mentioned, each one of: coffee, food, gas.")
    var stops: [String]

    static let instructions = """
    Read the rider's sentence and fill in only what they actually said. \
    Never invent a time, a length or a kind of road they did not mention.
    """

    var dictionary: [String: Any] {
        var out: [String: Any] = ["leaveNow": leaveNow, "leaveTomorrow": leaveTomorrow, "backBySunset": backBySunset, "stops": stops]
        if minutes > 0 { out["minutes"] = minutes }
        if taste != "unsaid" { out["taste"] = taste }
        if !leaveClock.isEmpty { out["leaveClock"] = leaveClock }
        if !backClock.isEmpty { out["backClock"] = backClock }
        return out
    }
}
#endif
