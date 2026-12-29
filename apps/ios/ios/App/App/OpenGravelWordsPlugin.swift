import Capacitor
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Reads a ride asked for in words the app's own rules can't ("something mellow, I have the
/// afternoon free") with Apple's model on this phone: nothing is sent anywhere. It only fills
/// in the choices the ride question already has; the page checks each one, and the rider sees
/// them before any ride is planned.
@objc(OpenGravelWordsPlugin)
public class OpenGravelWordsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OpenGravelWordsPlugin"
    public let jsName = "OpenGravelWords"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
    ]

    @objc func read(_ call: CAPPluginCall) {
        guard let text = call.getString("text")?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty, text.count <= 300 else {
            call.reject("No words to read", "invalid")
            return
        }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), case .available = SystemLanguageModel.default.availability {
            Task {
                do {
                    let session = LanguageModelSession(instructions: AskedRide.instructions)
                    let asked = try await session.respond(to: text, generating: AskedRide.self, options: GenerationOptions(sampling: .greedy)).content
                    call.resolve([
                        "minutes": asked.minutes, "roads": asked.roads.rawValue, "stops": asked.stops.map(\.rawValue),
                        "place": asked.place, "backBy": asked.backBy, "noTolls": asked.noTolls,
                    ])
                } catch {
                    call.reject("The words could not be read", "failed")
                }
            }
            return
        }
        #endif
        call.reject("This phone has no language model", "unavailable")
    }
}

#if canImport(FoundationModels)
@available(iOS 26.0, *)
@Generable
struct AskedRide {
    static let instructions = """
        You turn a motorcycle rider's sentence into the settings of a ride. Use only what the sentence says or clearly means. \
        Leave out everything else: 0 for minutes, notSaid for roads, no stops, empty text for place and backBy, false for noTolls. \
        If the sentence is not about a ride, leave out everything.
        """

    @Generable
    enum Roads: String {
        case notSaid, twisty, someGravel, mostlyDirt
    }

    @Generable
    enum Stop: String {
        case coffee, gas, food, overlook
    }

    @Guide(description: "How long to ride, in minutes: a quick spin is 60, a morning or an afternoon 180, all day 300. 0 when nothing is said about how long.", .range(0...720))
    var minutes: Int
    @Guide(description: "twisty for curves, leaning or smooth pavement; someGravel for a little unpaved; mostlyDirt for adventure, unpaved or getting muddy; notSaid otherwise")
    var roads: Roads
    @Guide(description: "Stops the rider asks for: hungry means food, a good photo means overlook, a low tank means gas. Usually none.", .maximumCount(3))
    var stops: [Stop]
    @Guide(description: "The town, park or place to ride to, copied from the sentence word for word. Empty when no place is named.")
    var place: String
    @Guide(description: "The clock time to be home, as 24-hour HH:MM, or the word dark for sunset. Empty when not said.")
    var backBy: String
    @Guide(description: "true only when the rider does not want to pay tolls")
    var noTolls: Bool
}
#endif
