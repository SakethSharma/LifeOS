/** One entry in the side drawer or the bottom bar. */
export interface NavItem {
  label: string;
  icon: string;
  route: string;
}

/** Side drawer: every section, including Reports, Trips and Info. */
export const SIDEBAR_NAV_ITEMS: readonly NavItem[] = [
  { label: "Dashboard", icon: "dashboard", route: "/dashboard" },
  { label: "Transactions", icon: "transactions", route: "/transactions" },
  { label: "Reports", icon: "reports", route: "/reports" },
  { label: "Trips", icon: "trips", route: "/trips" },
  { label: "AI Insights", icon: "ai", route: "/ai-insights" },
  { label: "Info", icon: "info", route: "/info" },
  { label: "Settings", icon: "settings", route: "/settings" },
];

/**
 * Bottom bar (phones): exactly these five, in this order. Trips stays in the
 * side drawer and on Home.
 */
export const BOTTOM_NAV_ITEMS: readonly NavItem[] = [
  { label: "Home", icon: "home", route: "/home" },
  { label: "Dashboard", icon: "dashboard", route: "/dashboard" },
  { label: "Transactions", icon: "transactions", route: "/transactions" },
  { label: "AI", icon: "ai", route: "/ai-insights" },
  { label: "Settings", icon: "settings", route: "/settings" },
];
