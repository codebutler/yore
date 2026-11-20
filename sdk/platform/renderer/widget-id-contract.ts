// Stable widget identity shared by retained values and renderer protocols.

export type WidgetId = number & { readonly __widgetId: unique symbol };
