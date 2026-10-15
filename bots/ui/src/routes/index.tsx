import { createFileRoute } from "@tanstack/react-router";
import { Dashboard } from "@/components/Dashboard";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Tether Clan Bots — Control dashboard" },
      { name: "description", content: "Run and watch the Tether Clan simulated-user fleet: spend, funnel, feed and reports." },
      { property: "og:title", content: "Tether Clan Bots — Control dashboard" },
      { property: "og:description", content: "Run and watch the Tether Clan simulated-user fleet." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Dashboard,
});
