import AVFoundation
import Capacitor
import Foundation
import Speech

/// Hears one short sentence from the rider and hands the words to the page
/// ("find gas", "how far", "yes"). iOS recognises them on this phone: the sound
/// is never sent anywhere and never kept, and a phone that can't do that says
/// it is not available rather than using Apple's servers.
@objc(OpenGravelListenPlugin)
public class OpenGravelListenPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OpenGravelListenPlugin"
    public let jsName = "OpenGravelListen"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    /// This long without a new word ends the sentence.
    private static let pauseSeconds = 1.2

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    /// Everything about the sentence being heard; touched on the main queue only.
    private var hearing: Hearing?

    private final class Hearing {
        let call: CAPPluginCall
        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        var task: SFSpeechRecognitionTask?
        var text = ""
        var ending: DispatchWorkItem?
        var tapped = false
        var before: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?

        init(call: CAPPluginCall) { self.call = call }
    }

    override public func load() {
        // A phone call or Siri takes the microphone: half a sentence is no answer.
        NotificationCenter.default.addObserver(
            self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
    }

    @objc func isAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": recognizer?.supportsOnDeviceRecognition == true])
    }

    @objc func listen(_ call: CAPPluginCall) {
        let seconds = min(15, max(2, call.getDouble("maxSeconds") ?? 6))
        let phrases = call.getArray("phrases", String.self) ?? []
        DispatchQueue.main.async {
            guard self.recognizer?.supportsOnDeviceRecognition == true else {
                call.reject("Speech can't be recognised on this phone.", "unavailable")
                return
            }
            // One sentence at a time: a new question replaces the old one.
            self.finish()
            let hearing = Hearing(call: call)
            self.hearing = hearing
            self.askPermission { allowed in
                guard self.hearing === hearing else { return }
                guard allowed else {
                    self.fail("The microphone or speech recognition is not allowed.", "denied")
                    return
                }
                self.begin(hearing, seconds: seconds, phrases: phrases)
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.finish()
            call.resolve()
        }
    }

    /// Answers on the main queue.
    private func askPermission(_ done: @escaping (Bool) -> Void) {
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else {
                DispatchQueue.main.async { done(false) }
                return
            }
            let answer: (Bool) -> Void = { allowed in DispatchQueue.main.async { done(allowed) } }
            if #available(iOS 17.0, *) {
                AVAudioApplication.requestRecordPermission(completionHandler: answer)
            } else {
                AVAudioSession.sharedInstance().requestRecordPermission(answer)
            }
        }
    }

    private func begin(_ hearing: Hearing, seconds: Double, phrases: [String]) {
        guard let recognizer, recognizer.isAvailable else {
            fail("Speech recognition is busy.", "unavailable")
            return
        }
        hearing.request.requiresOnDeviceRecognition = true
        hearing.request.shouldReportPartialResults = true
        hearing.request.contextualStrings = phrases
        do {
            let session = AVAudioSession.sharedInstance()
            hearing.before = (session.category, session.mode, session.categoryOptions)
            // The helmet's own microphone when there is one; music goes quiet meanwhile.
            try session.setCategory(.playAndRecord, mode: .default, options: [.duckOthers, .allowBluetooth, .defaultToSpeaker])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let input = hearing.engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else {
                fail("No microphone.", "unavailable")
                return
            }
            let request = hearing.request
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
            hearing.tapped = true
            hearing.engine.prepare()
            try hearing.engine.start()
        } catch {
            fail("The microphone could not be started.", "unavailable")
            return
        }
        end(hearing, after: seconds)
        let deadline = Date().addingTimeInterval(seconds)
        hearing.task = recognizer.recognitionTask(with: hearing.request) { [weak self, weak hearing] result, error in
            DispatchQueue.main.async {
                guard let self, let hearing, self.hearing === hearing else { return }
                if let result {
                    let text = result.bestTranscription.formattedString
                    if text != hearing.text, !text.isEmpty {
                        hearing.text = text
                        self.end(hearing, after: min(Self.pauseSeconds, max(0, deadline.timeIntervalSinceNow)))
                    }
                    if result.isFinal { self.finish() }
                } else if error != nil {
                    // Nothing said is an error to iOS; here it is an empty answer.
                    self.drop()
                }
            }
        }
    }

    private func end(_ hearing: Hearing, after seconds: Double) {
        hearing.ending?.cancel()
        let work = DispatchWorkItem { [weak self, weak hearing] in
            guard let self, let hearing, self.hearing === hearing else { return }
            self.finish()
        }
        hearing.ending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    @objc private func interrupted(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
        DispatchQueue.main.async { self.drop() }
    }

    private func finish() {
        guard let done = close() else { return }
        done.call.resolve(["text": done.text])
    }

    /// Cut off: a "yes" that was the start of something longer must not count.
    private func drop() {
        hearing?.text = ""
        finish()
    }

    private func fail(_ message: String, _ code: String) {
        close()?.call.reject(message, code)
    }

    /// Lets go of the microphone and gives the sound back to whoever had it.
    @discardableResult
    private func close() -> Hearing? {
        guard let hearing else { return nil }
        self.hearing = nil
        hearing.ending?.cancel()
        if hearing.tapped { hearing.engine.inputNode.removeTap(onBus: 0) }
        hearing.engine.stop()
        hearing.request.endAudio()
        hearing.task?.cancel()
        if let before = hearing.before {
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(before.category, mode: before.mode, options: before.options)
        }
        return hearing
    }
}
