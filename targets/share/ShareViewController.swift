import Security
import UIKit
import UniformTypeIdentifiers

class ShareViewController: UIViewController {

    static let appGroupIdentifier = "group.com.mauricio.lifeorganizer"
    static let queueKey = "queuedRecipeUrls"

    private let containerView: UIView = {
        let view = UIView()
        view.backgroundColor = UIColor.systemBackground
        view.layer.cornerRadius = 16
        view.translatesAutoresizingMaskIntoConstraints = false
        return view
    }()

    private let iconImageView: UIImageView = {
        let imageView = UIImageView()
        imageView.image = UIImage(named: "AppIcon")
        imageView.contentMode = .scaleAspectFit
        imageView.layer.cornerRadius = 12
        imageView.clipsToBounds = true
        imageView.translatesAutoresizingMaskIntoConstraints = false
        return imageView
    }()

    private let statusLabel: UILabel = {
        let label = UILabel()
        label.text = "Saving…"
        label.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
        label.textColor = .label
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        return label
    }()

    private let subtitleLabel: UILabel = {
        let label = UILabel()
        label.text = "Life Organizer"
        label.font = UIFont.systemFont(ofSize: 14, weight: .regular)
        label.textColor = .secondaryLabel
        label.numberOfLines = 2
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        return label
    }()

    override func viewDidLoad() {
        super.viewDidLoad()
        setupUI()
        handleSharedContent()
    }

    private func setupUI() {
        view.backgroundColor = UIColor.black.withAlphaComponent(0.4)

        view.addSubview(containerView)
        containerView.addSubview(iconImageView)
        containerView.addSubview(statusLabel)
        containerView.addSubview(subtitleLabel)

        NSLayoutConstraint.activate([
            containerView.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            containerView.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            containerView.widthAnchor.constraint(equalToConstant: 260),
            containerView.heightAnchor.constraint(equalToConstant: 170),

            iconImageView.topAnchor.constraint(equalTo: containerView.topAnchor, constant: 20),
            iconImageView.centerXAnchor.constraint(equalTo: containerView.centerXAnchor),
            iconImageView.widthAnchor.constraint(equalToConstant: 50),
            iconImageView.heightAnchor.constraint(equalToConstant: 50),

            statusLabel.topAnchor.constraint(equalTo: iconImageView.bottomAnchor, constant: 12),
            statusLabel.leadingAnchor.constraint(equalTo: containerView.leadingAnchor, constant: 16),
            statusLabel.trailingAnchor.constraint(equalTo: containerView.trailingAnchor, constant: -16),

            subtitleLabel.topAnchor.constraint(equalTo: statusLabel.bottomAnchor, constant: 4),
            subtitleLabel.leadingAnchor.constraint(equalTo: containerView.leadingAnchor, constant: 16),
            subtitleLabel.trailingAnchor.constraint(equalTo: containerView.trailingAnchor, constant: -16),
        ])
    }

    private func handleSharedContent() {
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let attachments = items.flatMap { $0.attachments ?? [] }
        let urlType = UTType.url.identifier
        let textType = UTType.plainText.identifier

        // Some apps send the caption and the link separately, so look for a real link first
        if let attachment = attachments.first(where: { $0.hasItemConformingToTypeIdentifier(urlType) }) {
            attachment.loadItem(forTypeIdentifier: urlType, options: nil) { [weak self] data, _ in
                self?.process(data as? URL ?? (data as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) })
            }
        } else if let attachment = attachments.first(where: { $0.hasItemConformingToTypeIdentifier(textType) }) {
            attachment.loadItem(forTypeIdentifier: textType, options: nil) { [weak self] data, _ in
                self?.process((data as? String).flatMap { ShareViewController.firstLink(in: $0) })
            }
        } else {
            process(nil)
        }
    }

    // Apps often share a caption with the link inside it
    private static func firstLink(in text: String) -> URL? {
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let range = NSRange(text.startIndex..., in: text)
        return detector?.matches(in: text, options: [], range: range)
            .compactMap { $0.url }
            .first { ShareViewController.isWebLink($0) }
    }

    private static func isWebLink(_ url: URL) -> Bool {
        let scheme = url.scheme?.lowercased()
        return (scheme == "https" || scheme == "http") && url.host != nil
    }

    private func process(_ url: URL?) {
        guard let url = url, ShareViewController.isWebLink(url) else {
            finish("Can't save this", "Share a link to a recipe or restaurant")
            return
        }

        // Queue first, so the link survives if the sheet is closed or there is no signal.
        // The app sends anything left in the queue the next time it opens.
        let link = url.absoluteString
        addToQueue(link)

        guard let account = ShareAccount.load() else {
            finish("Almost there", "Open Life Organizer once to finish saving")
            return
        }
        send(link, account: account)
    }

    private func send(_ link: String, account: ShareAccount) {
        var request = URLRequest(url: account.endpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = 12
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(account.token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["url": link])

        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            guard let self = self else { return }
            let status = (response as? HTTPURLResponse)?.statusCode

            switch status {
            case 200:
                self.removeFromQueue(link)
                let body = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
                if body?["status"] as? String == "duplicate" {
                    self.finish("Already saved", "This is in Life Organizer")
                } else {
                    self.finish("Saved!", "It will be in your Food tab shortly")
                }
            case 400:
                self.removeFromQueue(link)
                // failed-precondition is also a 400: the person has no household yet
                let body = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
                if body?["error"] as? String == "failed-precondition" {
                    self.finish("Not saved", "Join a household in Life Organizer first")
                } else {
                    self.finish("Can't save this", "This link isn't supported")
                }
            case 401:
                // The app issues a new key the next time it opens
                ShareAccount.delete()
                self.finish("Almost there", "Open Life Organizer once to finish saving")
            default:
                self.finish("Saved for later", "It will finish when you open Life Organizer")
            }
        }.resume()
    }

    private func addToQueue(_ link: String) {
        guard let defaults = UserDefaults(suiteName: ShareViewController.appGroupIdentifier) else { return }
        var queue = defaults.stringArray(forKey: ShareViewController.queueKey) ?? []
        if !queue.contains(link) {
            queue.append(link)
            defaults.set(queue, forKey: ShareViewController.queueKey)
        }
    }

    private func removeFromQueue(_ link: String) {
        guard let defaults = UserDefaults(suiteName: ShareViewController.appGroupIdentifier) else { return }
        let queue = defaults.stringArray(forKey: ShareViewController.queueKey) ?? []
        defaults.set(queue.filter { $0 != link }, forKey: ShareViewController.queueKey)
    }

    // Shows the result briefly, then returns to the app the person was in.
    private func finish(_ title: String, _ detail: String) {
        DispatchQueue.main.async {
            self.statusLabel.text = title
            self.subtitleLabel.text = detail
            UIAccessibility.post(notification: .announcement, argument: "\(title). \(detail)")
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
            self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        }
    }
}

// The key the app stores in the shared Keychain. It can only add recipes.
private struct ShareAccount: Decodable {
    let token: String
    let endpoint: URL

    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "shareAccount",
        kSecAttrAccessGroup as String: ShareViewController.appGroupIdentifier,
    ]

    static func load() -> ShareAccount? {
        var search = query
        search[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(ShareAccount.self, from: data)
    }

    static func delete() {
        SecItemDelete(query as CFDictionary)
    }
}
