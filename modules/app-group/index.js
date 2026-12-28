import { requireOptionalNativeModule } from 'expo';

// null on Android and in Expo Go
export default requireOptionalNativeModule('AppGroup');
