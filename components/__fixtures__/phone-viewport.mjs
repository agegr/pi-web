// hooks/useIsMobile.ts as a narrow phone answers it. Aliased in place of the
// hook, whose server snapshot is always a desktop's.
export const TOUCH_ROWS_QUERY = "(max-width: 640px), (pointer: coarse)";
export const useIsMobile = () => true;
export const useIsNarrowMobile = () => true;
export const useTouchRows = () => true;
