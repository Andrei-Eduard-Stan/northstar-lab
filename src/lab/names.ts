// Seed vocabulary for the fictional Northstar Labs organisation.

export interface TeamSpec {
  name: string;
  lead: string;
  titles: string[];
  size: number;
}

export interface DepartmentSpec {
  key: string;
  name: string;
  headTitle: string;
  /** Title of the executive the department head reports to. */
  reportsTo: string;
  teams: TeamSpec[];
}

export const EXECUTIVE_TITLES = [
  "Chief Executive Officer",
  "Chief Financial Officer",
  "Chief Operating Officer",
  "Chief Information Officer",
  "Chief People Officer",
  "General Counsel",
  "Executive Assistant",
  "Executive Assistant",
] as const;

export const DEPARTMENTS: DepartmentSpec[] = [
  {
    key: "finance",
    name: "Finance",
    headTitle: "Head of Finance",
    reportsTo: "Chief Financial Officer",
    teams: [
      { name: "Accounts Payable", lead: "Accounts Payable Lead", titles: ["Accounts Payable Analyst", "Accounts Payable Clerk"], size: 9 },
      { name: "Accounts Receivable", lead: "Accounts Receivable Lead", titles: ["Accounts Receivable Analyst", "Credit Control Analyst"], size: 7 },
      { name: "Payroll", lead: "Payroll Manager", titles: ["Payroll Specialist", "Payroll Administrator"], size: 5 },
      { name: "Financial Reporting", lead: "Financial Controller", titles: ["Management Accountant", "Financial Analyst", "Treasury Analyst"], size: 8 },
    ],
  },
  {
    key: "compliance",
    name: "Compliance",
    headTitle: "Head of Compliance",
    reportsTo: "General Counsel",
    teams: [
      { name: "Regulatory Compliance", lead: "Compliance Manager", titles: ["Compliance Analyst", "Regulatory Reporting Analyst"], size: 8 },
      { name: "Financial Crime", lead: "Financial Crime Manager", titles: ["Financial Crime Analyst", "KYC Analyst"], size: 6 },
      { name: "Risk", lead: "Risk Manager", titles: ["Risk Analyst"], size: 4 },
    ],
  },
  {
    key: "operations",
    name: "Operations",
    headTitle: "Head of Operations",
    reportsTo: "Chief Operating Officer",
    teams: [
      { name: "Client Services", lead: "Client Services Manager", titles: ["Client Services Associate", "Senior Client Services Associate"], size: 30 },
      { name: "Settlements", lead: "Settlements Manager", titles: ["Settlements Analyst", "Settlements Associate"], size: 18 },
      { name: "Fund Operations", lead: "Fund Operations Manager", titles: ["Fund Administrator", "Fund Accountant"], size: 30 },
      { name: "Facilities", lead: "Facilities Manager", titles: ["Facilities Coordinator", "Receptionist"], size: 6 },
      { name: "Business Change", lead: "Change Manager", titles: ["Business Analyst", "Project Coordinator"], size: 8 },
    ],
  },
  {
    key: "hr",
    name: "HR",
    headTitle: "HR Director",
    reportsTo: "Chief People Officer",
    teams: [
      { name: "HR Business Partnering", lead: "Senior HR Business Partner", titles: ["HR Business Partner", "HR Advisor"], size: 4 },
      { name: "Talent", lead: "Talent Acquisition Lead", titles: ["Recruiter", "Recruitment Coordinator"], size: 4 },
      { name: "People Operations", lead: "People Operations Manager", titles: ["HR Administrator", "Learning and Development Specialist"], size: 5 },
    ],
  },
  {
    key: "it",
    name: "IT",
    headTitle: "Head of IT Support",
    reportsTo: "Chief Information Officer",
    teams: [
      { name: "Service Desk", lead: "Service Desk Team Lead", titles: ["IT Support Analyst", "Senior IT Support Analyst"], size: 10 },
      { name: "End User Computing", lead: "End User Computing Lead", titles: ["Desktop Engineer", "IT Asset Coordinator"], size: 6 },
      { name: "Business Applications", lead: "Applications Manager", titles: ["Business Applications Analyst", "Application Support Analyst"], size: 6 },
    ],
  },
  {
    key: "infrastructure",
    name: "Infrastructure",
    headTitle: "Head of Infrastructure",
    reportsTo: "Chief Information Officer",
    teams: [
      { name: "Platform", lead: "Platform Lead", titles: ["Systems Engineer", "Senior Systems Engineer", "Cloud Engineer"], size: 6 },
      { name: "Network", lead: "Network Lead", titles: ["Network Engineer", "Infrastructure Analyst"], size: 6 },
    ],
  },
  {
    key: "cybersecurity",
    name: "Cybersecurity",
    headTitle: "Head of Cybersecurity",
    reportsTo: "Chief Information Officer",
    teams: [
      { name: "Security Operations", lead: "Security Operations Lead", titles: ["Security Analyst"], size: 6 },
      { name: "Identity and Access", lead: "Identity and Access Lead", titles: ["Identity and Access Analyst"], size: 3 },
    ],
  },
];

export const OFFICES = [
  { name: "London", weight: 0.6, phonePrefix: "020 7946 " },
  { name: "Manchester", weight: 0.25, phonePrefix: "0161 496 " },
  { name: "Edinburgh", weight: 0.15, phonePrefix: "0131 496 " },
] as const;

export const FIRST_NAMES = [
  "Aaliyah", "Adam", "Adebayo", "Aisha", "Alex", "Alice", "Amara", "Amelia", "Amir", "Ana",
  "Andrew", "Anika", "Arjun", "Ava", "Ben", "Bethany", "Bilal", "Callum", "Carla", "Catherine",
  "Chen", "Chloe", "Ciaran", "Connor", "Dalia", "Daniel", "David", "Deepa", "Eilidh", "Elena",
  "Eleanor", "Elliot", "Emeka", "Emily", "Erin", "Ethan", "Fatima", "Finlay", "Fiona", "Freya",
  "Gareth", "Grace", "Hamza", "Hannah", "Harriet", "Harvey", "Imogen", "Isaac", "Isla", "Jack",
  "James", "Jamal", "Jasmine", "Jessica", "Joanna", "Jonah", "Joseph", "Kai", "Karen", "Kate",
  "Kemi", "Kieran", "Laila", "Laura", "Leah", "Liam", "Lucy", "Mahmoud", "Maria", "Marcus",
  "Mark", "Maya", "Megan", "Mei", "Michael", "Mohammed", "Morgan", "Nadia", "Naomi", "Nathan",
  "Niamh", "Nikhil", "Noah", "Oliver", "Olivia", "Omar", "Owen", "Patrick", "Rachel", "Rahul",
  "Rebecca", "Reuben", "Rhys", "Rosa", "Ruth", "Ryan", "Saanvi", "Sam", "Sana", "Sarah",
  "Sean", "Sophie", "Stefan", "Tariq", "Thomas", "Tom", "Una", "Victoria", "Wei", "Yusuf", "Zara", "Zoe",
] as const;

export const SURNAMES = [
  "Abbott", "Adeyemi", "Ahmed", "Ali", "Anderson", "Armstrong", "Atkinson", "Bailey", "Baker", "Banerjee",
  "Barker", "Bell", "Bennett", "Bhatt", "Bird", "Brennan", "Brown", "Campbell", "Carter", "Chapman",
  "Chaudhry", "Clarke", "Collins", "Cooper", "Cunningham", "Das", "Davies", "Dixon", "Doherty", "Edwards",
  "Ellis", "Evans", "Farah", "Ferguson", "Fernandes", "Fletcher", "Foster", "Fraser", "Gallagher", "Gill",
  "Graham", "Grant", "Green", "Hall", "Hamilton", "Harris", "Hassan", "Hughes", "Hussain", "Iqbal",
  "Jackson", "James", "Johnson", "Jones", "Kaur", "Kelly", "Khan", "King", "Kowalski", "Lambert",
  "Lee", "Lewis", "Li", "Lloyd", "Macdonald", "Malik", "Marshall", "Martin", "Mason", "McKenzie",
  "Mensah", "Mitchell", "Moore", "Morris", "Murphy", "Murray", "Nash", "Nguyen", "Novak", "O'Brien",
  "Osei", "Owen", "Palmer", "Parker", "Patel", "Pearson", "Phillips", "Price", "Quinn", "Rahman",
  "Reid", "Richards", "Roberts", "Robertson", "Rossi", "Russell", "Scott", "Sharma", "Simpson", "Singh",
  "Stewart", "Sullivan", "Taylor", "Thompson", "Turner", "Walker", "Wallace", "Ward", "Watson", "White",
  "Williams", "Wilson", "Wong", "Wright", "Yilmaz", "Young", "Zhang",
] as const;
