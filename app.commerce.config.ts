import { defineConfig } from "@adobe/aio-commerce-lib-app/config";

export default defineConfig({
  metadata: {
    id: "customer-welcome-notifier",
    displayName: "Customer Welcome Notifier",
    description: "Notifies an external welcome service asynchronously when a new customer account is created via headless GraphQL registration.",
    version: "1.1.1",
    upgradeMode: "manual",
  },
  eventing: {
    commerce: [
      {
        provider: {
          label: "Customer Welcome Events",
          description: "Customer account save events for the welcome notifier.",
        },
        events: [
          {
            name: "observer.customer_save_commit_after",
            label: "Customer Saved",
            description: "Post-commit customer save. The handler skips updates.",
            fields: [
              { name: "entity_id" },
              { name: "email" },
              { name: "created_at" },
              { name: "updated_at" },
            ],
            runtimeActions: ["my-app/welcome-notifier"],
          },
        ],
      },
    ],
  },
  adminUi: {
    customer: {
      massActions: [
        {
          id: "welcome-delivery-history",
          label: "Welcome Delivery History",
          title: "Welcome Delivery History",
          type: "view",
          path: "#/delivery-history",
          aclProtected: true,
          selectionLimit: 1,
        },
      ],
    },
  },
});
