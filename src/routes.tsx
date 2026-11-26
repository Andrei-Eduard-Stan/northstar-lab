import type { ReactElement } from "react";
import { BarChart3Icon, CloudIcon, FlaskConicalIcon, FolderTreeIcon, GraduationCapIcon, IdCardIcon, LaptopIcon, ServerIcon, SquareTerminalIcon, TicketIcon, WorkflowIcon, type LucideIcon } from "lucide-react";
import { AutomationPage } from "@/pages/automation";
import { AzurePage } from "@/pages/azure";
import { EndpointsPage } from "@/pages/endpoints";
import { ReportsPage } from "@/pages/reports";
import { HomePage } from "@/pages/home";
import { IdentityPage } from "@/pages/identity";
import { InfrastructurePage } from "@/pages/infrastructure";
import { LabControlPage } from "@/pages/lab-control";
import { LearnPage } from "@/pages/learn";
import { ServiceDeskPage } from "@/pages/service-desk";
import { TerminalPage } from "@/pages/terminal";

export interface AppRoute {
  /** "/" is the index route; others are paths under the shell. */
  path: string;
  element: ReactElement;
  /** Set for routes that appear in the top navigation. */
  label?: string;
  icon?: LucideIcon;
}

// Single source of truth for routes; the shell's navigation maps over it.
export const routes: AppRoute[] = [
  { path: "/", element: <HomePage />, label: "Directory", icon: FolderTreeIcon },
  { path: "/infrastructure", element: <InfrastructurePage />, label: "Infrastructure", icon: ServerIcon },
  { path: "/identity", element: <IdentityPage />, label: "Identity", icon: IdCardIcon },
  { path: "/azure", element: <AzurePage />, label: "Azure", icon: CloudIcon },
  { path: "/endpoints", element: <EndpointsPage />, label: "Endpoints", icon: LaptopIcon },
  { path: "/service-desk", element: <ServiceDeskPage />, label: "Service Desk", icon: TicketIcon },
  { path: "/terminal", element: <TerminalPage />, label: "Terminal", icon: SquareTerminalIcon },
  { path: "/automation", element: <AutomationPage />, label: "Automation", icon: WorkflowIcon },
  { path: "/reports", element: <ReportsPage />, label: "Reports", icon: BarChart3Icon },
  { path: "/learn", element: <LearnPage />, label: "Learn", icon: GraduationCapIcon },
  { path: "/lab-control", element: <LabControlPage />, label: "Lab Control", icon: FlaskConicalIcon },
];
