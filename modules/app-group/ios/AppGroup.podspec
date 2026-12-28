Pod::Spec.new do |s|
  s.name           = 'AppGroup'
  s.version        = '1.0.0'
  s.summary        = 'Shares data with the Life Organizer widget and share extension'
  s.author         = 'Life Organizer'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '16.4' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
