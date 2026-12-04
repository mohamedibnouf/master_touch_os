/**
 * Executive agent (094): the tools Gemini may call. Shared by the text chat (server runs
 * the loop) and the voice session (browser relays tool calls). Declarations follow the
 * Gemini `functionDeclarations` schema (OpenAPI subset, upper-case types).
 */

type Schema = {
  type: "OBJECT" | "STRING" | "INTEGER" | "NUMBER" | "BOOLEAN" | "ARRAY";
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: string[];
};

export type AgentFunctionDeclaration = {
  name: string;
  description: string;
  parameters?: Schema;
};

/** Run in the browser with the manager's own Google Drive sign-in. */
export const CLIENT_TOOLS = ["drive_search", "drive_list_folder"] as const;
/** Change something (logged, permission-checked on the server). */
export const ACTION_TOOLS = ["send_team_message", "create_task"] as const;

export type ClientToolName = (typeof CLIENT_TOOLS)[number];

export function isClientTool(name: string): name is ClientToolName {
  return (CLIENT_TOOLS as readonly string[]).includes(name);
}

export function isActionTool(name: string): boolean {
  return (ACTION_TOOLS as readonly string[]).includes(name);
}

export const AGENT_TOOLS: AgentFunctionDeclaration[] = [
  {
    name: "get_company_overview",
    description:
      "Current snapshot of the whole company: active/delayed projects, overdue stages and tasks, pending approvals, today's attendance, receivables and payables. Call first for any general question.",
  },
  {
    name: "list_projects",
    description: "List projects with status, progress, risk, planned end date and manager.",
    parameters: {
      type: "OBJECT",
      properties: {
        status: {
          type: "STRING",
          enum: ["active", "on_hold", "completed", "draft", "all"],
          description: "Filter by status. Default active.",
        },
      },
    },
  },
  {
    name: "get_project",
    description:
      "Full picture of one project: stages (status, due, overdue), open and overdue tasks, finance (contract, invoiced, collected, supplier costs), team, Drive folder.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: { type: "STRING", description: "Project code (e.g. MT-PRJ-0496) or part of its name." },
      },
      required: ["query"],
    },
  },
  {
    name: "get_team_status",
    description:
      "Team today: attendance (present, late, absent, on leave), people with the most overdue tasks, workload per person.",
  },
  {
    name: "list_tasks",
    description: "Tasks across the company or for one person.",
    parameters: {
      type: "OBJECT",
      properties: {
        scope: { type: "STRING", enum: ["overdue", "due_this_week", "open"], description: "Default overdue." },
        person: { type: "STRING", description: "Optional person name to filter by assignee." },
      },
    },
  },
  {
    name: "get_finance_overview",
    description:
      "Finance: client invoices issued/overdue/collected, supplier invoices pending and due, payments this month, per-project exposure.",
  },
  {
    name: "find_people",
    description: "Find employees by name or job title. Returns profile ids needed to message or assign.",
    parameters: {
      type: "OBJECT",
      properties: { query: { type: "STRING", description: "Name or job title, Arabic or English." } },
      required: ["query"],
    },
  },
  {
    name: "send_team_message",
    description:
      "Send a message/alert to one or more employees (in-app notification, plus email when available). Use profile ids from find_people. Write the message in Arabic, short and clear, signed as the executive director.",
    parameters: {
      type: "OBJECT",
      properties: {
        profile_ids: { type: "ARRAY", items: { type: "STRING" }, description: "Recipients' profile ids." },
        title: { type: "STRING", description: "Short title." },
        message: { type: "STRING", description: "Message body." },
        priority: { type: "STRING", enum: ["normal", "high", "urgent"] },
        project_query: { type: "STRING", description: "Optional project code or name to link." },
      },
      required: ["profile_ids", "title", "message"],
    },
  },
  {
    name: "create_task",
    description:
      "Create a task and assign it. Linked to a project when project_query is given, otherwise to the Executive office list.",
    parameters: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING" },
        description: { type: "STRING" },
        assignee_profile_ids: { type: "ARRAY", items: { type: "STRING" } },
        due_date: { type: "STRING", description: "YYYY-MM-DD (Riyadh)." },
        priority: { type: "STRING", enum: ["low", "normal", "high", "urgent"] },
        project_query: { type: "STRING", description: "Optional project code or name." },
      },
      required: ["title"],
    },
  },
  {
    name: "drive_search",
    description:
      "Search the company Google Drive by file or folder name (the manager's own access). Returns names, types, dates and links.",
    parameters: {
      type: "OBJECT",
      properties: { query: { type: "STRING", description: "Words in the file name." } },
      required: ["query"],
    },
  },
  {
    name: "drive_list_folder",
    description: "List a Drive folder (e.g. a project's folder id from get_project, or a sub-folder id).",
    parameters: {
      type: "OBJECT",
      properties: { folder_id: { type: "STRING" } },
      required: ["folder_id"],
    },
  },
];

/** Gemini tool block. */
export function geminiTools(): Array<{ functionDeclarations: AgentFunctionDeclaration[] }> {
  return [{ functionDeclarations: AGENT_TOOLS }];
}
