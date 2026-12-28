import ExpoModulesCore
import Security
import WidgetKit

private let appGroupIdentifier = "group.com.mauricio.lifeorganizer"
private let widgetDataKey = "widgetData"
private let queueKey = "queuedRecipeUrls"

internal final class AppGroupUnavailableException: Exception, @unchecked Sendable {
  override var reason: String {
    "Failed to access App Group \(appGroupIdentifier)"
  }
}

internal final class KeychainException: GenericException<OSStatus>, @unchecked Sendable {
  override var reason: String {
    "Keychain error \(param)"
  }
}

// An app group also works as a Keychain access group, so the share extension can read this item
private let shareAccountQuery: [String: Any] = [
  kSecClass as String: kSecClassGenericPassword,
  kSecAttrService as String: "shareAccount",
  kSecAttrAccessGroup as String: appGroupIdentifier,
]

private func sharedDefaults() throws -> UserDefaults {
  guard let defaults = UserDefaults(suiteName: appGroupIdentifier) else {
    throw AppGroupUnavailableException()
  }
  return defaults
}

public final class AppGroupModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AppGroup")

    // Widget
    AsyncFunction("setWidgetData") { (json: String) in
      try sharedDefaults().set(json, forKey: widgetDataKey)
      WidgetCenter.shared.reloadAllTimelines()
    }

    // Recipe links queued by the share extension
    AsyncFunction("getQueuedUrls") { () -> [String] in
      try sharedDefaults().stringArray(forKey: queueKey) ?? []
    }

    AsyncFunction("removeUrl") { (url: String) in
      let defaults = try sharedDefaults()
      let urls = defaults.stringArray(forKey: queueKey) ?? []
      defaults.set(urls.filter { $0 != url }, forKey: queueKey)
    }

    AsyncFunction("clearQueue") {
      try sharedDefaults().removeObject(forKey: queueKey)
    }

    // JSON with the key the share extension uses to save recipes
    AsyncFunction("getShareAccount") { () -> String? in
      var query = shareAccountQuery
      query[kSecReturnData as String] = true
      var result: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &result)
      if status == errSecItemNotFound {
        return nil
      }
      guard status == errSecSuccess, let data = result as? Data else {
        throw KeychainException(status)
      }
      return String(data: data, encoding: .utf8)
    }

    AsyncFunction("setShareAccount") { (json: String) in
      SecItemDelete(shareAccountQuery as CFDictionary)
      var item = shareAccountQuery
      item[kSecValueData as String] = Data(json.utf8)
      item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      let status = SecItemAdd(item as CFDictionary, nil)
      guard status == errSecSuccess else {
        throw KeychainException(status)
      }
    }

    AsyncFunction("clearShareAccount") {
      _ = SecItemDelete(shareAccountQuery as CFDictionary)
    }
  }
}
