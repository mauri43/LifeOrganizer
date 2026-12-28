import React from 'react';
import { TouchableOpacity } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { Extrapolation, interpolate, useAnimatedStyle } from 'react-native-reanimated';

export default function SwipeableRow({ onSwipeableRightOpen, ...props }) {
  return (
    <ReanimatedSwipeable
      {...props}
      // Rows only have right-hand actions, so any open is a right open
      onSwipeableOpen={onSwipeableRightOpen ? () => onSwipeableRightOpen() : undefined}
    />
  );
}

export function SwipeDeleteAction({ translation, onPress, style, children }) {
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translation.value, [-100, -50, 0], [1, 0.8, 0], Extrapolation.CLAMP),
    transform: [{ scale: interpolate(translation.value, [-100, 0], [1, 0.5], Extrapolation.CLAMP) }],
  }));

  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.8}>
      <Animated.View style={[style, animatedStyle]}>{children}</Animated.View>
    </TouchableOpacity>
  );
}
