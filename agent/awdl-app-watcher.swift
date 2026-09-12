// awdl-app-watcher: blocks AWDL while a watched app runs.
//
// This runs as a per-user LaunchAgent because NSWorkspace app notifications
// need a GUI session, which a root LaunchDaemon does not have. It is event
// driven: it wakes only on an app launch, an app quit, or a change to the
// watched list. Nothing polls.

import AppKit
import Foundation

let socketPath = "/var/run/awdl-controller.sock"
let configurationDirectory = FileManager.default
    .homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/awdl-controller")
let configurationFile = configurationDirectory.appendingPathComponent("watched-apps.json")

func log(_ message: String) {
    FileHandle.standardError.write(Data("\(message)\n".utf8))
}

// MARK: - Helper socket

/// One request, one JSON reply, over the same socket the extension uses.
@discardableResult
func askHelper(_ request: String) -> [String: Any]? {
    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    if descriptor < 0 {
        return nil
    }
    defer { close(descriptor) }

    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = socketPath.utf8CString
    guard pathBytes.count <= MemoryLayout.size(ofValue: address.sun_path) else {
        return nil
    }
    withUnsafeMutablePointer(to: &address.sun_path) { destination in
        destination.withMemoryRebound(to: CChar.self, capacity: pathBytes.count) { target in
            for (index, byte) in pathBytes.enumerated() {
                target[index] = byte
            }
        }
    }

    let connected = withUnsafePointer(to: &address) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { generic in
            connect(descriptor, generic, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    if connected < 0 {
        log("cannot reach the AWDL helper")
        return nil
    }

    // A helper that never answers must not wedge this agent.
    var timeout = timeval(tv_sec: 2, tv_usec: 0)
    setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

    let line = request + "\n"
    _ = line.withCString { send(descriptor, $0, strlen($0), 0) }

    var buffer = [UInt8](repeating: 0, count: 1024)
    let received = recv(descriptor, &buffer, buffer.count, 0)
    guard received > 0 else {
        return nil
    }

    let data = Data(buffer[0..<received])
    return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
}

// MARK: - Watched list

func readWatchedBundleIdentifiers() -> Set<String> {
    guard let data = try? Data(contentsOf: configurationFile),
          let identifiers = try? JSONSerialization.jsonObject(with: data) as? [String] else {
        return []
    }
    return Set(identifiers.map { $0.lowercased() })
}

// MARK: - Watcher

final class Watcher {
    private var watched: Set<String> = []
    private var observers: [NSObjectProtocol] = []
    /// Set only while this agent holds a block, so it never undoes a block the
    /// user made themselves.
    private var restoreMode: String?
    private var restoreUntil: Int = 0
    private var configurationWatch: DispatchSourceFileSystemObject?

    func start() {
        watched = readWatchedBundleIdentifiers()
        log("watching \(watched.count) app(s)")
        observeConfigurationFile()

        // Block based observers are used on purpose. The selector form is
        // delivered through the Objective-C runtime and does not arrive in a
        // plain command line tool.
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
            let observer = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
                self?.applicationChanged(notification)
            }
            observers.append(observer)
        }

        // An app may already be running when the agent starts.
        synchronize()
    }

    private func watchedAppIsRunning() -> Bool {
        NSWorkspace.shared.runningApplications.contains { application in
            guard let identifier = application.bundleIdentifier?.lowercased() else {
                return false
            }
            return watched.contains(identifier)
        }
    }

    /// Brings the helper in line with whether a watched app is running.
    func synchronize() {
        let shouldBlock = watchedAppIsRunning()

        if shouldBlock, restoreMode == nil {
            // Remember the user's own setting so quitting the app restores it
            // instead of always allowing AWDL.
            guard let status = askHelper("status") else {
                return
            }
            restoreMode = status["mode"] as? String ?? "allowed"
            restoreUntil = status["until"] as? Int ?? 0
            askHelper("block")
            log("watched app started: AWDL blocked")
            return
        }

        if !shouldBlock {
            releaseHold()
        }
    }

    /// Restores what the user had before this agent blocked. Does nothing when
    /// the agent holds no block.
    func releaseHold() {
        guard let previous = restoreMode else {
            return
        }
        if previous == "blocked" {
            askHelper(restoreUntil > 0 ? "block \(restoreUntil)" : "block")
        } else {
            askHelper("allow")
        }
        restoreMode = nil
        restoreUntil = 0
        log("watched apps quit: AWDL restored to \(previous)")
    }

    private func applicationChanged(_ notification: Notification) {
        guard let application = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
              let identifier = application.bundleIdentifier?.lowercased() else {
            return
        }
        guard watched.contains(identifier) else {
            return
        }
        log("app event for \(identifier)")
        synchronize()
    }

    /// Reloads the list when the extension rewrites it. No timer involved.
    private func observeConfigurationFile() {
        try? FileManager.default.createDirectory(at: configurationDirectory, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: configurationFile.path) {
            try? Data("[]".utf8).write(to: configurationFile)
        }

        let descriptor = open(configurationFile.path, O_EVTONLY)
        guard descriptor >= 0 else {
            return
        }

        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: descriptor,
            eventMask: [.write, .delete, .rename, .extend],
            queue: .main
        )
        source.setEventHandler { [weak self] in
            guard let self else { return }
            let events = source.data
            self.watched = readWatchedBundleIdentifiers()
            log("watched list reloaded: \(self.watched.count) app(s)")
            self.synchronize()

            // An atomic rewrite replaces the inode, so re-open to keep watching.
            if events.contains(.delete) || events.contains(.rename) {
                source.cancel()
                self.observeConfigurationFile()
            }
        }
        source.setCancelHandler { close(descriptor) }
        source.resume()
        configurationWatch = source
    }
}

let watcher = Watcher()
watcher.start()

// Ignore the default action first, or the process could die before the
// dispatch source ever runs its handler.
signal(SIGTERM, SIG_IGN)
let terminationSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
terminationSource.setEventHandler {
    watcher.releaseHold()
    exit(0)
}
terminationSource.resume()

RunLoop.main.run()
