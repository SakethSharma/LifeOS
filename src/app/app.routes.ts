import { Routes } from "@angular/router";

export const routes: Routes = [
  {
    path: "",
    redirectTo: "home",
    pathMatch: "full",
  },

  {
    path: "home",
    loadComponent: () =>
      import("./features/home/home.component").then((m) => m.HomeComponent),
    title: "LifeOS — Home",
  },

  {
    path: "",
    loadComponent: () =>
      import("./layout/layout.component").then((m) => m.LayoutComponent),
    children: [
      {
        path: "dashboard",
        loadComponent: () =>
          import("./features/dashboard/dashboard.component").then(
            (m) => m.DashboardComponent,
          ),
        title: "Dashboard — LifeOS",
      },

      {
        path: "transactions",
        loadComponent: () =>
          import("./features/transactions/transactions.component").then(
            (m) => m.TransactionsComponent,
          ),
        title: "Transactions — LifeOS",
      },

      {
        path: "transactions/:id",
        loadComponent: () =>
          import(
            "./features/transactions/transaction-detail/transaction-detail.component"
          ).then((m) => m.TransactionDetailComponent),
        title: "Transaction receipt — LifeOS",
      },

      {
        path: "trips",
        loadComponent: () =>
          import("./features/trips/trip-list/trip-list.component").then(
            (m) => m.TripListComponent,
          ),
        title: "Trips — LifeOS",
      },

      {
        path: "trips/:id",
        loadComponent: () =>
          import("./features/trips/trip-detail/trip-detail.component").then(
            (m) => m.TripDetailComponent,
          ),
        title: "Trip — LifeOS",
      },

      {
        path: "reports",
        loadComponent: () =>
          import("./features/reports/reports.component").then((m) => m.ReportsComponent),
        title: "Financial Reports — LifeOS",
      },

      {
        path: "ai-insights",
        loadComponent: () =>
          import("./features/ai-insights/ai-insights.component").then(
            (m) => m.AiInsightsComponent,
          ),
        title: "AI Insights — LifeOS",
      },

      {
        path: "info",
        loadComponent: () =>
          import("./features/info/info.component").then((m) => m.InfoComponent),
        title: "Info — LifeOS",
      },

      {
        path: "settings",
        loadComponent: () =>
          import("./features/settings/settings.component").then(
            (m) => m.SettingsComponent,
          ),
        title: "Settings — LifeOS",
      },
    ],
  },

  {
    path: "**",
    redirectTo: "home",
  },
];
