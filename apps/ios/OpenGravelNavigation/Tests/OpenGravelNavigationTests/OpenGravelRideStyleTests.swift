import CoreLocation
import XCTest
@testable import OpenGravelNavigation

final class OpenGravelRideStyleTests: XCTestCase {
    private func date(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }
    private let philadelphia = CLLocationCoordinate2D(latitude: 39.95, longitude: -75.16)

    func testNoonIsDayAndMidnightIsNight() {
        // 2026-06-21 17:00Z is about 1 PM in Philadelphia; 05:00Z is 1 AM.
        XCTAssertEqual(OpenGravelRideStyle.look(at: date("2026-06-21T17:00:00Z"), coordinate: philadelphia), .day)
        XCTAssertEqual(OpenGravelRideStyle.look(at: date("2026-06-21T05:00:00Z"), coordinate: philadelphia), .night)
    }

    func testSolarElevationMatchesTheAlmanac() {
        // Summer-solstice noon in Philadelphia: 90 - 39.95 + 23.44 ≈ 73.5°.
        let noon = OpenGravelRideStyle.solarElevation(at: date("2026-06-21T17:04:00Z"), latitude: 39.95, longitude: -75.16)
        XCTAssertEqual(noon, 73.5, accuracy: 1)
        // 2026-12-13 sunset in Philadelphia is about 16:36 EST (21:36Z): the sun is near 0°.
        let sunset = OpenGravelRideStyle.solarElevation(at: date("2026-12-13T21:36:00Z"), latitude: 39.95, longitude: -75.16)
        XCTAssertEqual(sunset, -0.8, accuracy: 1)
    }

    func testOnlyStyleDocumentsAreSaved() {
        XCTAssertTrue(OpenGravelRideStyle.isStyle(Data(#"{"version":8,"layers":[],"sources":{}}"#.utf8)))
        XCTAssertFalse(OpenGravelRideStyle.isStyle(Data(#"{"error":"base style unavailable"}"#.utf8)))
        XCTAssertFalse(OpenGravelRideStyle.isStyle(Data("<html>".utf8)))
    }

    func testTheFallbackStaysDarkAtNight() {
        XCTAssertTrue(OpenGravelRideStyle.fallback(.night).absoluteString.hasSuffix("/styles/dark"))
        XCTAssertTrue(OpenGravelRideStyle.fallback(.day).absoluteString.hasSuffix("/styles/liberty"))
    }

    func testStyleURLsPointAtOpenGravel() {
        XCTAssertEqual(OpenGravelRideStyle.remoteURL(.night).absoluteString, "https://opengravel.henning.rodeo/api/map-style/night")
    }
}
