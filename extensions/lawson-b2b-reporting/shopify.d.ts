declare const shopify: {
  tools: {
    register(name: string, handler: (params?: Record<string, unknown>) => Promise<unknown>): void;
  };
};
