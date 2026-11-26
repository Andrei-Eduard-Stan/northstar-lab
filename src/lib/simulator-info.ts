// Text for the header's "About this simulator" panel: what Northstar Labs is
// and its main limitations (the full list is docs/SIMULATION_LIMITATIONS.md).

export const SIMULATOR_TITLE = "Training simulator, not a live system";

export const SIMULATOR_SUMMARY = "Practise IT administration safely: nothing you do here changes a real system.";

export const SIMULATOR_FACTS: readonly string[] = [
  "A simulated company, Northstar Labs, running entirely in this browser. Nothing here connects to your real Active Directory, Entra ID, Microsoft 365, Azure, Intune or devices.",
  "Sign-ins, sync, device check-ins and deployments are calculated by the lab on lab time, not observed live. Lab Control can move the clock forward.",
  "Your lab is saved in this browser only: other people can't see it, and clearing the site's data resets it.",
];

export const SIMULATOR_LIMITS: readonly string[] = [
  "The console runs a PowerShell 7 subset written for this app, not Microsoft PowerShell, and Python is a subset too. Only the commands and modules the lab lists exist.",
  "Microsoft Graph, Azure, Terraform and Bicep are simulated against the lab's own tenant and subscription. No real tokens, API calls or deployments are involved.",
  "Passwords are checked against the policy and then discarded; they're never stored.",
  "Personas are for learning, not a security boundary: anyone using this browser can switch them.",
  "Many real features aren't modelled, such as Group Policy processing, replication, PIM and Autopilot. The project's simulation limitations document lists them all.",
];
