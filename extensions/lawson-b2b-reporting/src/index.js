// Runs in Shopify's Sidekick sandbox; backend authentication is attached by Shopify.
const MAX_LIMIT = 20;

function integerInRange(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, parsed));
}

export default () => {
  shopify.tools.register("get_repeat_b2b_locations", async (params = {}) => {
    const limit = integerInRange(params.limit, 10, 1, MAX_LIMIT);
    const offset = integerInRange(params.offset, 0, 0, 10_000);
    const response = await fetch(`/api/sidekick/b2b-repeat-locations?limit=${limit}&offset=${offset}`);
    if (!response.ok) {
      return {
        status: "report_unavailable",
        message: "The prepared B2B report could not be retrieved. Refresh it from the embedded app and try again.",
      };
    }
    return response.json();
  });
};
