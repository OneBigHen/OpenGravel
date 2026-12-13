import CoreLocation
import Foundation

/// OpenGravel's own basemap for the native ride screen, served by the web app
/// (`/api/map-style/day|night`, src/infrastructure/map/ride-style.ts): gravel
/// drawn tan, tracks visible from z12, and the Night palette after dark.
///
/// The ride screen must never wait on a weak signal or open blank, so the
/// style resolves in this order: the copy saved from the last ride (instantly,
/// refreshed in the background), else a fresh download bounded to a few
/// seconds, else OpenFreeMap's stock Liberty.
public enum OpenGravelRideStyle {
    public enum Look: String, Sendable {
        case day
        case night
    }

    public static let server = URL(string: "https://opengravel.henning.rodeo")!
    /// The stock basemaps, used only when neither a saved copy nor the server
    /// answers: still dark at night, never a white screen on the handlebars.
    public static func fallback(_ look: Look) -> URL {
        URL(string: look == .day
            ? "https://tiles.openfreemap.org/styles/liberty"
            : "https://tiles.openfreemap.org/styles/dark")!
    }

    public static func remoteURL(_ look: Look) -> URL {
        server.appendingPathComponent("api/map-style/\(look.rawValue)")
    }

    static func cacheURL(_ look: Look) -> URL {
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        return folder.appendingPathComponent("opengravel-ride-style-\(look.rawValue).json")
    }

    /// Day while the sun is above civil twilight (-6°) where the rider is.
    public static func look(at date: Date, coordinate: CLLocationCoordinate2D) -> Look {
        solarElevation(at: date, latitude: coordinate.latitude, longitude: coordinate.longitude) > -6 ? .day : .night
    }

    /// The sun's elevation in degrees (low-precision almanac, good to ~0.5°).
    static func solarElevation(at date: Date, latitude: Double, longitude: Double) -> Double {
        let rad = Double.pi / 180
        let days = date.timeIntervalSince1970 / 86_400 + 2_440_587.5 - 2_451_545.0
        let meanLongitude = (280.460 + 0.9856474 * days).truncatingRemainder(dividingBy: 360)
        let anomaly = (357.528 + 0.9856003 * days).truncatingRemainder(dividingBy: 360) * rad
        let eclipticLongitude = (meanLongitude + 1.915 * sin(anomaly) + 0.020 * sin(2 * anomaly)) * rad
        let obliquity = (23.439 - 0.0000004 * days) * rad
        let declination = asin(sin(obliquity) * sin(eclipticLongitude))
        let rightAscension = atan2(cos(obliquity) * sin(eclipticLongitude), cos(eclipticLongitude))
        let siderealTime = (280.46061837 + 360.98564736629 * days).truncatingRemainder(dividingBy: 360) * rad
        let hourAngle = siderealTime + longitude * rad - rightAscension
        let lat = latitude * rad
        return asin(sin(lat) * sin(declination) + cos(lat) * cos(declination) * cos(hourAngle)) / rad
    }

    /// Whether `data` is a style document MapLibre can load.
    static func isStyle(_ data: Data) -> Bool {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return object["version"] as? Int == 8 && object["layers"] is [Any]
    }

    /// Downloads the look and saves it; returns the saved file, or nil.
    @discardableResult
    static func download(_ look: Look, timeout: TimeInterval) async -> URL? {
        // A whole-request deadline, not just an idle gap between bytes: a
        // trickling signal must not hold the ride screen closed.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }
        let request = URLRequest(url: remoteURL(look), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              isStyle(data)
        else { return nil }
        let file = cacheURL(look)
        guard (try? data.write(to: file, options: .atomic)) != nil else { return nil }
        return file
    }

    /// The style URL to open the ride screen with. Never throws, never blank.
    /// Whatever it returns, both looks are refreshed in the background, so the
    /// first ride after dark already has its night copy saved.
    public static func resolve(_ look: Look) async -> URL {
        defer { refreshInBackground() }
        if let saved = saved(look) { return saved }
        return await download(look, timeout: 4) ?? fallback(look)
    }

    static func saved(_ look: Look) -> URL? {
        let file = cacheURL(look)
        guard let data = try? Data(contentsOf: file), isStyle(data) else { return nil }
        return file
    }

    static func refreshInBackground() {
        Task.detached(priority: .background) {
            for look in [Look.day, .night] { await download(look, timeout: 20) }
        }
    }
}
