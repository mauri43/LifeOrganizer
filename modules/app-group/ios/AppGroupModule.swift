import ExpoModulesCore
import WidgetKit

private let appGroupIdentifier = "group.com.mauricio.lifeorganizer"
private let widgetDataKey = "widgetData"
private let queueKey = "queuedRecipeUrls"

internal final class AppGroupUnavailableException: Exception, @unchecked Sendable {
  override var reason: String {
    "Failed to access App Group \(appGroupIdentifier)"
  }
}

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
  }
}
