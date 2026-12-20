import * as SliderPrimitive from '@radix-ui/react-slider';
import type { ComponentProps } from 'react';

export function Slider(props: ComponentProps<typeof SliderPrimitive.Root>) {
  return (
    <SliderPrimitive.Root {...props} className={`ui-slider ${props.className ?? ''}`}>
      <SliderPrimitive.Track className="ui-slider-track"><SliderPrimitive.Range className="ui-slider-range" /></SliderPrimitive.Track>
      <SliderPrimitive.Thumb className="ui-slider-thumb" />
    </SliderPrimitive.Root>
  );
}
