/** Curated study path over existing, independently graded Northstar exercises.
 * No duplicate exercise definitions and no changes to evaluation criteria.
 * This is interview practice inspired by an IT Operations Engineer vacancy,
 * not an official Jane Street assessment or a prediction of interview questions.
 */
export interface InterviewExercise {
  exerciseId: string;
  why: string;
  interviewQuestion: string;
}

export interface InterviewPhase {
  id: string;
  title: string;
  description: string;
  exercises: InterviewExercise[];
}

export const INTERVIEW_PHASES: InterviewPhase[] = [
  {
    id: "first-pass",
    title: "First pass: core operational troubleshooting",
    description: "Work these first if your interview is imminent. Prioritise diagnosis, impact, evidence and safe remediation.",
    exercises: [
      { exerciseId: "ts-share-access", why: "AD group membership and share access after an organisational change", interviewQuestion: "How would you separate DNS, SMB connectivity, identity and permissions when a share becomes inaccessible?" },
      { exerciseId: "ws-service-recovery", why: "Windows services, remote diagnostics and durable recovery", interviewQuestion: "Why isn't restarting a stopped service necessarily a permanent fix?" },
      { exerciseId: "ws-firewall-port", why: "TCP ports, firewall scope and least-disruptive change control", interviewQuestion: "How do you verify whether a port is blocked without disabling security controls?" },
      { exerciseId: "ps-disabled-report", why: "Foundational PowerShell objects, filtering and reporting", interviewQuestion: "How would you build a repeatable AD report rather than inspect accounts one by one?" },
    ],
  },
  {
    id: "second-pass",
    title: "Second pass: infrastructure and access control",
    description: "Use these to deepen the technical reasoning behind common operations incidents.",
    exercises: [
      { exerciseId: "net-dns-publish", why: "DNS names, A records, aliases and verification", interviewQuestion: "What can a successful DNS lookup prove, and what can it not prove?" },
      { exerciseId: "ad-least-privilege-share", why: "Share and NTFS authorisation without overgranting access", interviewQuestion: "How do you diagnose Access Denied when the server is reachable?" },
      { exerciseId: "ps-unlock-pipeline", why: "Safe PowerShell pipeline administration", interviewQuestion: "How do you prevent a bulk account operation from changing the wrong users?" },
      { exerciseId: "ep-app-pilot", why: "Endpoint application assignments and check-in validation", interviewQuestion: "What would you check when an assigned application fails to install on a managed device?" },
    ],
  },
  {
    id: "deeper-practice",
    title: "Deeper practice: provisioning and application failures",
    description: "Useful for follow-up technical interviews; optional for a short-notice initial screening.",
    exercises: [
      { exerciseId: "ad-new-starter", why: "Active Directory provisioning and identity lifecycle", interviewQuestion: "How would you automate new-starter provisioning safely and prove it completed?" },
      { exerciseId: "ts-expired-secret", why: "Application authentication and incident recovery", interviewQuestion: "How would you investigate an overnight service-to-service authentication failure?" },
    ],
  },
];

export const INTERVIEW_EXERCISE_IDS = INTERVIEW_PHASES.flatMap((phase) => phase.exercises.map((e) => e.exerciseId));
