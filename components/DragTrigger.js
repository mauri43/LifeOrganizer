import React from 'react';
import { TouchableOpacity } from 'react-native';
import { useReorderableDrag } from 'react-native-reorderable-list';

// Long-press to pick up a row. Must be rendered inside a ReorderableList item.
export default function DragTrigger({ children, ...props }) {
  const drag = useReorderableDrag();
  return (
    <TouchableOpacity {...props} onLongPress={drag}>
      {children}
    </TouchableOpacity>
  );
}
