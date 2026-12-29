// macOS only. Encode the disposable phone link for the local pairing example.
import CoreImage
import Foundation

guard let link = readLine(), readLine() == nil,
      let parts = URLComponents(string: link),
      let port = parts.port, (1...65535).contains(port),
      let id = parts.fragment, UUID(uuidString: id) != nil,
      link == "http://127.0.0.1:\(port)/phone#\(id)" else { exit(1) }

guard let code = CIFilter(name: "CIQRCodeGenerator", parameters: [
    "inputMessage": Data(link.utf8), "inputCorrectionLevel": "M"
])?.outputImage else { exit(1) }

// Keep four white modules around the code and enlarge without blurring the edges.
let border = CIImage(color: .white).cropped(to: code.extent.insetBy(dx: -4, dy: -4))
let image = code.composited(over: border).samplingNearest()
    .transformed(by: CGAffineTransform(scaleX: 12, y: 12))
let context = CIContext(options: [.useSoftwareRenderer: true])
guard let png = context.pngRepresentation(of: image, format: .RGBA8,
                                            colorSpace: CGColorSpaceCreateDeviceRGB()) else { exit(1) }
FileHandle.standardOutput.write(png)
