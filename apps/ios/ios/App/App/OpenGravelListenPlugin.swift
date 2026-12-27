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
    /// A Bluetooth helmet can take a moment to switch to its microphone; longer than this and the rider is told.
    private static let openSeconds = 4.0
    /// iOS's own "No speech detected" (kAFAssistantErrorDomain): silence, not a fault.
    private static let nothingSaid = 1110

    /// iOS closes an app that asks for the microphone without saying why, so a build missing those words can't listen.
    private static let mayAsk = ["NSMicrophoneUsageDescription", "NSSpeechRecognitionUsageDescription"]
        .allSatisfy { Bundle.main.object(forInfoDictionaryKey: $0) != nil }

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    /// The sentence being heard; touched on the main queue only.
    private var hearing: Hearing?
    /// Opening and closing the microphone waits for the audio hardware, seconds at
    /// worst. It must never hold up the map, so it happens here, one after another.
    private let audio = DispatchQueue(label: "rodeo.henning.opengravel.listen", qos: .userInitiated)

    private final class Hearing {
        let call: CAPPluginCall
        let request = SFSpeechAudioBufferRecognitionRequest()
        // Main queue only.
        var task: SFSpeechRecognitionTask?
        var text = ""
        var ending: DispatchWorkItem?
        // Audio queue only.
        var engine: AVAudioEngine?
        var before: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?

        init(call: CAPPluginCall) { self.call = call }
    }

    override public func load() {
        // A phone call or Siri takes the microphone: half a sentence is no answer.
        NotificationCenter.default.addObserver(
            self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
    }

    @objc func isAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": Self.mayAsk && recognizer?.supportsOnDeviceRecognition == true])
    }

    @objc func listen(_ call: CAPPluginCall) {
        let seconds = min(15, max(2, call.getDouble("maxSeconds") ?? 6))
        let phrases = call.getArray("phrases", String.self) ?? []
        DispatchQueue.main.async {
            guard Self.mayAsk, self.recognizer?.supportsOnDeviceRecognition == true else {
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
        guard recognizer?.isAvailable == true else {
            fail("Speech recognition is busy.", "unavailable")
            return
        }
        hearing.request.requiresOnDeviceRecognition = true
        hearing.request.shouldReportPartialResults = true
        hearing.request.contextualStrings = phrases
        #if DEBUG
        // A simulator has no rider and can't load the on-device model: the next
        // recorded sentence in this folder is heard instead, by Apple's servers.
        if let next = Self.nextRecordedSentence() {
            hearing.request.requiresOnDeviceRecognition = false
            recognize(hearing, seconds: seconds)
            hearing.request.append(next)
            return
        }
        #endif
        after(Self.openSeconds, hearing) { $0.fail("The microphone did not start.", "unavailable") }
        audio.async {
            let open = Self.open(hearing)
            DispatchQueue.main.async {
                // Given up on meanwhile: `close` has already queued letting go of it.
                guard self.hearing === hearing else { return }
                if open {
                    self.recognize(hearing, seconds: seconds)
                } else {
                    self.fail("The microphone could not be started.", "unavailable")
                }
            }
        }
    }

    /// Audio queue only.
    private static func open(_ hearing: Hearing) -> Bool {
        let session = AVAudioSession.sharedInstance()
        hearing.before = (session.category, session.mode, session.categoryOptions)
        do {
            // The helmet's own microphone when there is one; music goes quiet meanwhile.
            try session.setCategory(.playAndRecord, mode: .default, options: [.duckOthers, .allowBluetoothHFP, .defaultToSpeaker])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let engine = AVAudioEngine()
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { return false }
            let request = hearing.request
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
            hearing.engine = engine
            engine.prepare()
            try engine.start()
            return true
        } catch {
            return false
        }
    }

    /// Audio queue only: lets go of the microphone and gives the sound back to whoever had it.
    private static func letGo(_ hearing: Hearing) {
        if let engine = hearing.engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            hearing.engine = nil
        }
        guard let before = hearing.before else { return }
        hearing.before = nil
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(before.category, mode: before.mode, options: before.options)
    }

    #if DEBUG
    private static var sentencesHeard = 0

    private static func nextRecordedSentence() -> AVAudioPCMBuffer? {
        guard let folder = ProcessInfo.processInfo.environment["OG_LISTEN_FOLDER"],
              let file = try? AVAudioFile(forReading: URL(fileURLWithPath: "\(folder)/\(sentencesHeard + 1).wav")),
              let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: buffer)) != nil else { return nil }
        sentencesHeard += 1
        return buffer
    }
    #endif

    private func recognize(_ hearing: Hearing, seconds: Double) {
        let deadline = Date().addingTimeInterval(seconds)
        after(seconds, hearing) { $0.finish() }
        hearing.task = recognizer?.recognitionTask(with: hearing.request) { [weak self, weak hearing] result, error in
            DispatchQueue.main.async {
                guard let self, let hearing, self.hearing === hearing else { return }
                if let result {
                    let text = result.bestTranscription.formattedString
                    if text != hearing.text, !text.isEmpty {
                        hearing.text = text
                        self.after(min(Self.pauseSeconds, max(0, deadline.timeIntervalSinceNow)), hearing) { $0.finish() }
                    }
                    if result.isFinal { self.finish() }
                } else if let error {
                    if (error as NSError).code == Self.nothingSaid {
                        self.drop()
                    } else {
                        self.fail("Speech recognition stopped.", "unavailable")
                    }
                }
            }
        }
    }

    /// One clock per sentence: a new deadline replaces the last.
    private func after(_ seconds: Double, _ hearing: Hearing, _ then: @escaping (OpenGravelListenPlugin) -> Void) {
        hearing.ending?.cancel()
        let work = DispatchWorkItem { [weak self, weak hearing] in
            guard let self, let hearing, self.hearing === hearing else { return }
            then(self)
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

    private func close() -> Hearing? {
        guard let hearing else { return nil }
        self.hearing = nil
        hearing.ending?.cancel()
        hearing.request.endAudio()
        hearing.task?.cancel()
        audio.async { Self.letGo(hearing) }
        return hearing
    }
}
