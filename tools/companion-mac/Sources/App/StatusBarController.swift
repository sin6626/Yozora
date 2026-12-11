import AppKit
import Foundation

@MainActor
final class StatusBarController: NSObject, NSMenuDelegate {
	struct Handlers {
		let onMenuWillOpen: @MainActor () -> Void
		let onTogglePause: @MainActor () -> Void
		let onTestConnection: @MainActor () -> Void
		let onToggleLaunchAtLogin: @MainActor () -> Void
		let onOpenConfig: @MainActor () -> Void
		let onReloadConfig: @MainActor () -> Void
		let onRequestPermission: @MainActor () -> Void
		let onQuit: @MainActor () -> Void
	}

	private let statusItem: NSStatusItem
	private let menu = NSMenu()
	private let digitFont: NSFont
	private let smallFont: NSFont
	private let normalIcon: NSImage
	private let dimmedIcon: NSImage
	private let handlers: Handlers

	private let primaryItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
	private let secondaryItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
	private let sessionCountsItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
	private let todayCountsItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
	private let togglePauseItem = NSMenuItem(title: "", action: #selector(handleTogglePause), keyEquivalent: "")
	private let testConnectionItem = NSMenuItem(title: "立即测试连接", action: #selector(handleTestConnection), keyEquivalent: "")
	private let launchAtLoginItem = NSMenuItem(title: "开机自动启动", action: #selector(handleToggleLaunchAtLogin), keyEquivalent: "")
	private let openConfigItem = NSMenuItem(title: "打开配置文件", action: #selector(handleOpenConfig), keyEquivalent: "")
	private let reloadConfigItem = NSMenuItem(title: "重新加载配置", action: #selector(handleReloadConfig), keyEquivalent: "")
	private let permissionItem = NSMenuItem(title: "", action: #selector(handleRequestPermission), keyEquivalent: "")
	private let permissionHintItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
	private let quitItem = NSMenuItem(title: "退出 Yozora Pulse", action: #selector(handleQuit), keyEquivalent: "q")

	init(handlers: Handlers) {
		self.handlers = handlers
		self.digitFont = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize(for: .small), weight: .regular)
		self.smallFont = NSFont.systemFont(ofSize: NSFont.smallSystemFontSize)
		self.normalIcon = Self.makeTemplateIcon(dimmed: false)
		self.dimmedIcon = Self.makeTemplateIcon(dimmed: true)

		let sampleWidth = NSString(string: PulsePolicies.statusWidthSampleText)
			.size(withAttributes: [.font: digitFont]).width
		let fixedLength = ceil(18.0 + 4.0 + sampleWidth + 10.0)
		self.statusItem = NSStatusBar.system.statusItem(withLength: fixedLength)

		super.init()
		configureButton()
		configureMenu()
	}

	func update(presentation: PulsePresentation, launchAtLoginEnabled: Bool) {
		if let button = statusItem.button {
			button.image = presentation.dimmedIcon ? dimmedIcon : normalIcon
			button.attributedTitle = NSAttributedString(
				string: presentation.statusTitle,
				attributes: [.font: digitFont]
			)
			button.toolTip = presentation.primaryStatusLine
		}

		primaryItem.title = presentation.primaryStatusLine
		secondaryItem.attributedTitle = NSAttributedString(
			string: presentation.secondaryStatusLine,
			attributes: [.font: smallFont, .foregroundColor: NSColor.secondaryLabelColor]
		)
		sessionCountsItem.attributedTitle = NSAttributedString(
			string: presentation.sessionCountsLine,
			attributes: [.font: digitFont, .foregroundColor: NSColor.secondaryLabelColor]
		)
		todayCountsItem.attributedTitle = NSAttributedString(
			string: presentation.todayCountsLine,
			attributes: [.font: digitFont, .foregroundColor: NSColor.secondaryLabelColor]
		)

		togglePauseItem.title = presentation.togglePauseTitle
		togglePauseItem.isEnabled = presentation.canTestConnection
		testConnectionItem.isEnabled = presentation.canTestConnection
		launchAtLoginItem.state = launchAtLoginEnabled ? .on : .off
		permissionItem.title = presentation.permissionLine
		permissionItem.isEnabled = presentation.permissionActionEnabled
		if let hint = presentation.permissionHintLine {
			permissionHintItem.isHidden = false
			permissionHintItem.attributedTitle = NSAttributedString(
				string: hint,
				attributes: [.font: smallFont, .foregroundColor: NSColor.tertiaryLabelColor]
			)
		} else {
			permissionHintItem.isHidden = true
		}
	}

	func menuWillOpen(_ menu: NSMenu) {
		handlers.onMenuWillOpen()
	}

	private func configureButton() {
		guard let button = statusItem.button else {
			return
		}
		button.image = normalIcon
		button.imagePosition = .imageLeading
		button.alignment = .left
		button.setAccessibilityLabel("Yozora Pulse")
	}

	private func configureMenu() {
		menu.autoenablesItems = false
		menu.delegate = self

		for item in [primaryItem, secondaryItem, sessionCountsItem, todayCountsItem, permissionHintItem] {
			item.isEnabled = false
		}
		for item in [togglePauseItem, testConnectionItem, launchAtLoginItem, openConfigItem, reloadConfigItem, permissionItem, quitItem] {
			item.target = self
		}

		menu.addItem(primaryItem)
		menu.addItem(secondaryItem)
		menu.addItem(.separator())
		menu.addItem(sessionCountsItem)
		menu.addItem(todayCountsItem)
		menu.addItem(.separator())
		menu.addItem(togglePauseItem)
		menu.addItem(testConnectionItem)
		menu.addItem(.separator())
		menu.addItem(launchAtLoginItem)
		menu.addItem(openConfigItem)
		menu.addItem(reloadConfigItem)
		menu.addItem(.separator())
		menu.addItem(permissionItem)
		menu.addItem(permissionHintItem)
		menu.addItem(.separator())
		menu.addItem(quitItem)

		statusItem.menu = menu
	}

	private static func makeTemplateIcon(dimmed: Bool) -> NSImage {
		let size = NSSize(width: 18, height: 18)
		let image = NSImage(size: size, flipped: false) { _ in
			let strokeColor = NSColor.labelColor.withAlphaComponent(dimmed ? 0.45 : 1.0)
			strokeColor.setStroke()
			strokeColor.setFill()

			let keycap = NSBezierPath(roundedRect: NSRect(x: 2.5, y: 3.5, width: 13.0, height: 11.0), xRadius: 2.8, yRadius: 2.8)
			keycap.lineWidth = 1.4
			keycap.stroke()

			let pulse = NSBezierPath()
			pulse.lineWidth = 1.4
			pulse.lineCapStyle = .round
			pulse.lineJoinStyle = .round
			pulse.move(to: NSPoint(x: 5.0, y: 9.0))
			pulse.line(to: NSPoint(x: 7.0, y: 9.0))
			pulse.line(to: NSPoint(x: 8.3, y: 11.6))
			pulse.line(to: NSPoint(x: 9.8, y: 6.4))
			pulse.line(to: NSPoint(x: 11.0, y: 9.0))
			pulse.line(to: NSPoint(x: 13.0, y: 9.0))
			pulse.stroke()

			if dimmed {
				let slash = NSBezierPath()
				slash.lineWidth = 1.4
				slash.lineCapStyle = .round
				slash.move(to: NSPoint(x: 3.2, y: 2.5))
				slash.line(to: NSPoint(x: 14.8, y: 15.5))
				slash.stroke()
			}
			return true
		}
		image.isTemplate = true
		return image
	}

	@objc private func handleTogglePause() { handlers.onTogglePause() }
	@objc private func handleTestConnection() { handlers.onTestConnection() }
	@objc private func handleToggleLaunchAtLogin() { handlers.onToggleLaunchAtLogin() }
	@objc private func handleOpenConfig() { handlers.onOpenConfig() }
	@objc private func handleReloadConfig() { handlers.onReloadConfig() }
	@objc private func handleRequestPermission() { handlers.onRequestPermission() }
	@objc private func handleQuit() { handlers.onQuit() }
}
