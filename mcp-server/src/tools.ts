import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { monthLabel, t } from "./locale.js";
import { ProfileSyntaxError, type ProfileMemos } from "./profile.js";
import {
  APP_URI,
  CommitmentInputSchema,
  CommitmentTargetSchema,
  EXPLAIN_KEYS,
  GlanceSchema,
  viewStorySchema,
  type BriefingEffort,
  type BriefingModel,
  type DetailTab,
  type GlanceBriefing,
  type JsonObject,
  type LanguagePref,
  type OverviewMode,
  type PersonaId,
  type SavedInsight,
  type SidebarPref,
  type TabId,
  type ThemeMode,
  type ViewStoryBundle,
} from "./schemas.js";
import {
  makeTextSummary,
  ProfileValidationError,
  readAppHtml,
  type WorkbenchStore,
} from "./store.js";

export function registerWorkbenchResourcesAndTools(server: McpServer, store: WorkbenchStore): void {
  const { pluginRoot } = store;

  registerAppResource(
    server,
    "Fit&Meal Coach Workbench",
    APP_URI,
    {},
    async () => {
      const htmlText = await readAppHtml(pluginRoot);
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: htmlText,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    "open_fitnmeal_workbench",
    {
      title: "Fit&Meal Coach",
      description:
        "Opens the interactive Fit&Meal coaching workbench (from the side panel + menu or the sidebar). Also call it to show newly saved insights in the UI right away.",
      inputSchema: z.object({
        datasetId: z.string().optional().describe("Dataset ID to switch to (omit to keep the active one)"),
        tab: z
          .enum(["overview", "review", "analyze", "insights", "profile"])
          .optional()
          .describe("Tab to show first (overview | review (monthly commitments) | analyze | insights | profile)"),
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Fit&Meal Coach" },
            { type: "global", title: "Fit&Meal Coach" },
          ],
        },
      },
    },
    async (args: { datasetId?: string; tab?: TabId }) => {
      if (args.datasetId) {
        const targetId = args.datasetId;
        await store.updateState((state) => {
          if (state.datasets.some((d) => d.id === targetId)) {
            state.activeDatasetId = targetId;
          }
        });
      }
      const payload = await store.buildUiPayload(args.tab);
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_load_csv",
    {
      title: "Load Fit&Meal CSV",
      description: "Saves CSV text dropped or chosen in the UI and aggregates it with the Python analyzer.",
      inputSchema: z.object({
        filename: z.string().optional(),
        csvText: z.string().optional(),
        preset: z.enum(["local_latest"]).optional(),
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ["app"],
        },
      },
    },
    async (args: { filename?: string; csvText?: string; preset?: "local_latest" }) => {
      try {
        let filename = args.filename || "uploaded.csv";
        let csvText = args.csvText || "";

        if (args.preset === "local_latest") {
          const presets = await store.findPresets();
          if (!presets.localCsvName) {
            return {
              isError: true,
              content: [{ type: "text", text: t("워크스페이스에서 fitnmeal_*.csv 파일을 찾지 못했습니다.", "No fitnmeal_*.csv file in the workspace.") }],
            };
          }
          filename = presets.localCsvName;
          csvText = await fs.readFile(path.join(pluginRoot, filename), "utf-8");
        }

        if (!csvText.trim()) {
          return {
            isError: true,
            content: [{ type: "text", text: t("비어 있는 CSV입니다. Fit&Meal에서 내보낸 CSV를 선택해 주세요.", "The CSV is empty. Choose a CSV exported from Fit&Meal.") }],
          };
        }

        await store.loadCsvText(filename, csvText);
        const payload = await store.buildUiPayload("overview");
        return {
          content: [{ type: "text", text: makeTextSummary(payload) }],
          structuredContent: payload,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: msg }],
        };
      }
    },
  );

  registerAppTool(
    server,
    "fitnmeal_select_dataset",
    {
      title: "Select Dataset",
      description: "Makes one of the saved datasets the active one.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const { result: found } = await store.updateState((state) => {
        if (!state.datasets.some((d) => d.id === datasetId)) return false;
        state.activeDatasetId = datasetId;
        return true;
      });
      if (!found) {
        return { isError: true, content: [{ type: "text", text: t("해당 데이터셋을 찾지 못했습니다.", "Dataset not found.") }] };
      }
      const payload = await store.buildUiPayload("overview");
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_save_profile",
    {
      title: "Save User Profile",
      description:
        "Saves the coaching profile (user-profile.md). Form mode sends profile (structured fields) + memos (per-section notes); markdown mode sends the raw profileMarkdown. On a YAML syntax error or invalid field values the existing file is kept and an error is returned.",
      inputSchema: z.object({
        profileMarkdown: z.string().optional(),
        profile: z.record(z.string(), z.unknown()).optional(),
        memos: z.record(z.string(), z.string()).optional(),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { profileMarkdown?: string; profile?: Record<string, unknown>; memos?: Record<string, string> }) => {
      const fail = (text: string, issues: string[] = []) => ({
        isError: true,
        content: [{ type: "text" as const, text }],
        structuredContent: { saved: false, issues },
      });
      const structured = args.profile !== undefined || args.memos !== undefined;
      if (structured === (args.profileMarkdown !== undefined)) {
        return fail(t("profile/memos(폼 모드) 또는 profileMarkdown(마크다운 모드) 중 하나만 보내야 합니다.", "Send either profile/memos (form mode) or profileMarkdown (markdown mode), not both."));
      }
      let warnings: string[] = [];
      try {
        if (structured) await store.writeProfileStructured(args.profile ?? {}, (args.memos ?? {}) as ProfileMemos);
        else warnings = await store.writeProfile(args.profileMarkdown ?? "");
      } catch (err) {
        if (err instanceof ProfileSyntaxError) return fail(err.message, [err.message]);
        if (err instanceof ProfileValidationError) return fail(err.message, err.issues);
        throw err;
      }
      const payload = await store.buildUiPayload();
      return {
        content: [
          {
            type: "text",
            text: warnings.length
              ? t(`프로필이 저장되었습니다. 확인할 점: ${warnings.join(" / ")}`, `Profile saved. Please check: ${warnings.join(" / ")}`)
              : t("프로필이 저장되었습니다.", "Profile saved."),
          },
        ],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_save_prefs",
    {
      title: "Save UI Preferences",
      description: "Persists UI preferences: theme (system | light | dark), AI briefing model and effort, wide-screen sidebar (expanded | rail), overview mode (glance | detail) and detail tab.",
      inputSchema: z.object({
        theme: z.enum(["system", "light", "dark"]).optional(),
        autoAiBriefing: z.boolean().optional(),
        briefingModel: z.enum(["off", "flash", "pro"]).optional(),
        briefingEffort: z.enum(["low", "medium", "high"]).optional(),
        sidebar: z.enum(["expanded", "rail"]).optional(),
        overviewMode: z.enum(["glance", "detail"]).optional(),
        detailTab: z.enum(["workout", "diet", "comprehensive"]).optional(),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: {
      theme?: ThemeMode;
      autoAiBriefing?: boolean;
      briefingModel?: BriefingModel;
      briefingEffort?: BriefingEffort;
      sidebar?: SidebarPref;
      overviewMode?: OverviewMode;
      detailTab?: DetailTab;
    }) => {
      const { state } = await store.updateState((s) => {
        if (args.theme) s.theme = args.theme;
        if (args.briefingModel) {
          s.briefingModel = args.briefingModel;
          s.autoAiBriefing = args.briefingModel !== "off";
        } else if (typeof args.autoAiBriefing === "boolean") {
          s.autoAiBriefing = args.autoAiBriefing;
          s.briefingModel = args.autoAiBriefing ? (s.briefingModel === "off" ? "flash" : s.briefingModel) : "off";
        }
        if (args.briefingEffort) {
          s.briefingEffort = args.briefingEffort;
        }
        if (args.sidebar) {
          s.sidebar = args.sidebar;
        }
        if (args.overviewMode) s.overviewMode = args.overviewMode;
        if (args.detailTab) s.detailTab = args.detailTab;
      });
      return {
        content: [{ type: "text", text: t("환경설정이 저장되었습니다.", "Preferences saved.") }],
        structuredContent: {
          theme: state.theme,
          autoAiBriefing: state.autoAiBriefing,
          briefingModel: state.briefingModel,
          briefingEffort: state.briefingEffort,
          sidebar: state.sidebar,
          overviewMode: state.overviewMode,
          detailTab: state.detailTab,
        },
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_set_language",
    {
      title: "Set Workbench Language",
      description:
        "Sets the workbench language (auto | ko | en) and reports the UI's locale, which resolves auto. Returns the full workbench payload, re-analyzed in the new language when it changed.",
      inputSchema: z.object({
        language: z.enum(["auto", "ko", "en"]).optional(),
        uiLocale: z.string().max(35).optional(),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { language?: LanguagePref; uiLocale?: string }) => {
      const payload = await store.runExclusive(async () => {
        const state = await store.readState();
        if (args.language) state.language = args.language;
        if (args.uiLocale) state.uiLocale = args.uiLocale;
        await store.writeState(state);
        return store.buildUiPayload();
      });
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_get_briefing",
    {
      title: "Get Dataset AI Briefing",
      description: "Returns the AI chart-notes and conclusions briefing JSON saved for a dataset.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const briefing = await store.readBriefing(datasetId);
      return {
        content: [{ type: "text", text: briefing ? t("브리핑 준비 완료", "Briefing ready") : t("브리핑 생성 대기 중", "Waiting for the briefing") }],
        structuredContent: { datasetId, ready: Boolean(briefing), briefing },
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_delete_dataset",
    {
      title: "Delete Dataset",
      description:
        "Removes a loaded dataset from the list and deletes the workbench's copy of the CSV, its analysis summary and AI briefing. The original CSV file and saved insights stay.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const removed = await store.deleteDataset(datasetId);
      if (!removed) {
        return { isError: true, content: [{ type: "text", text: t("해당 데이터셋을 찾지 못했습니다.", "Dataset not found.") }] };
      }
      const payload = await store.buildUiPayload();
      return {
        content: [{ type: "text", text: t("데이터셋이 삭제되었습니다.", "Dataset deleted.") }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_update_commitment",
    {
      title: "Update Commitment",
      description:
        "Accepts a monthly commitment (accept: proposed → active, at most 3 a month), drops it (drop), or changes its target (edit_target).",
      inputSchema: z.object({
        id: z.string(),
        action: z.enum(["accept", "drop", "edit_target"]),
        target: CommitmentTargetSchema.optional(),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { id: string; action: "accept" | "drop" | "edit_target"; target?: unknown }) => {
      try {
        const updated = await store.updateCommitment(args);
        const payload = await store.buildUiPayload();
        const verb = {
          accept: t("약속으로 담았습니다", "Added as a commitment"),
          drop: t("그만뒀습니다", "Dropped"),
          edit_target: t("목표를 바꿨습니다", "Target changed"),
        }[args.action];
        return {
          content: [{ type: "text", text: `'${String(updated.title ?? args.id)}' ${verb}.` }],
          structuredContent: payload,
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  );

  registerAppTool(
    server,
    "fitnmeal_adopt_suggestion",
    {
      title: "Adopt Coach Pick",
      description:
        "Adds a coach pick from the glance view as an active commitment for next month in one click. The target comes from the metric's default rule; the 3-a-month limit applies. Only possible from the latest month's data.",
      inputSchema: z.object({
        metric: z.string().describe("metric from review.suggested_metrics"),
        reason: z.string().optional().describe("reason from review.suggested_metrics (for the why text)"),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { metric: string; reason?: string }) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const review = await store.readReview(activeMeta);
      const fail = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
      if (!activeMeta?.month || !review || review.error)
        return fail(t("이 데이터의 월간 기록이 없어 약속을 담을 수 없습니다.", "This data has no monthly record, so no commitment can be added."));
      if (review.is_latest_month === false) {
        const latest = (review.history_months as string[] | undefined)?.at(-1);
        return fail(t(`약속은 가장 최근 달(${monthLabel(latest)}) 데이터에서 담을 수 있습니다.`, `Commitments can only be added from the latest month's data (${monthLabel(latest)}).`));
      }
      try {
        const { added, errors } = await store.adoptSuggestion(args.metric, activeMeta.month, args.reason);
        if (!added.length) return fail(String(errors[0]?.error ?? t("약속을 담지 못했습니다.", "Couldn't add the commitment.")));
        const payload = await store.buildUiPayload();
        const c = added[0];
        return {
          content: [
            {
              type: "text",
              text: t(
                `${monthLabel(c.targetMonth)} 약속으로 담았어요: ${String(c.title)}. 목표 숫자는 이달의 약속에서 바꿀 수 있어요.`,
                `Added as a ${monthLabel(c.targetMonth)} commitment: ${String(c.title)}. You can change the target in Monthly commitments.`,
              ),
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  registerAppTool(
    server,
    "fitnmeal_replace_history_month",
    {
      title: "Replace Monthly Snapshot",
      description:
        "Saves the month's record again from the dataset's CSV. It overwrites even a saved record covering a longer period, so call it only after the user confirms.",
      inputSchema: z.object({ datasetId: z.string().optional().describe("Omit for the active dataset") }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { datasetId?: string }) => {
      const state = await store.readState();
      const targetId = args.datasetId || state.activeDatasetId;
      if (!targetId || !state.datasets.some((d) => d.id === targetId)) {
        return { isError: true, content: [{ type: "text", text: t("해당 데이터셋을 찾지 못했습니다.", "Dataset not found.") }] };
      }
      try {
        const review = await store.writeDatasetHistory(targetId, true);
        const payload = await store.buildUiPayload();
        return {
          content: [{ type: "text", text: t(`${monthLabel(review?.month)} 월간 기록을 이 CSV 기준으로 다시 저장했습니다.`, `Saved the ${monthLabel(review?.month)} monthly record again from this CSV.`) }],
          structuredContent: payload,
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  );

  registerAppTool(
    server,
    "fitnmeal_reset_history",
    {
      title: "Reset Monthly Review History",
      description:
        "Resets monthly snapshots and commitments. Nothing is deleted: the old records move to history.reset-<time> in the data folder.",
      inputSchema: z.object({ confirm: z.literal(true) }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async () => {
      const backup = await store.resetHistory();
      const payload = await store.buildUiPayload();
      return {
        content: [
          {
            type: "text",
            text: backup
              ? t(`월별 기록과 약속을 초기화했습니다. 이전 기록은 ${path.basename(backup)}에 보관됩니다.`, `Monthly records and commitments were reset. The old records are kept in ${path.basename(backup)}.`)
              : t("초기화할 기록이 없습니다.", "There are no records to reset."),
          },
        ],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_get_insight_ids",
    {
      title: "Get Saved Insight IDs",
      description:
        "Returns the IDs of saved insights so the UI can check whether a new insight arrived without rebuilding the full workbench payload.",
      inputSchema: z.object({}),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async () => {
      const state = await store.readState();
      const insightIds = state.insights.map((i) => i.id);
      return {
        content: [{ type: "text", text: `${insightIds.length}` }],
        structuredContent: {
          insightIds,
          latestId: insightIds[0] ?? null,
        },
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_delete_insight",
    {
      title: "Delete Saved Insight",
      description: "Deletes a saved insight card.",
      inputSchema: z.object({ insightId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ insightId }: { insightId: string }) => {
      await store.updateState((state) => {
        state.insights = state.insights.filter((item) => item.id !== insightId);
      });
      const payload = await store.buildUiPayload("insights");
      return {
        content: [{ type: "text", text: t("인사이트가 삭제되었습니다.", "Insight deleted.") }],
        structuredContent: payload,
      };
    },
  );

  server.registerTool(
    "fitnmeal_get_active_context",
    {
      title: "Get Active Fit&Meal Context",
      description:
        "Returns the analysis JSON of the CSV active in the Fit&Meal workbench, the user profile, recent insights, the monthly review (monthlyReview: last month's grades, monthly trends, goal pace, candidate commitments), the metrics usable for commitments (metricCatalog), and workbenchLanguage (ko | en): write everything you save back in that language. Call it first when handling an analysis request from the workbench. Categories in the JSON are codes (late_night, tired, shoulder, ...); write them as plain words.",
      inputSchema: z.object({
        persona: z.enum(["trainer", "nutrition", "overview"]).optional(),
        focusAreas: z.array(z.string()).optional(),
      }),
    },
    async (args: { persona?: PersonaId; focusAreas?: string[] }) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const [analysis, profileInfo] = await Promise.all([
        activeMeta ? store.readAnalysis(activeMeta.id) : Promise.resolve(null),
        store.readProfileParsed(),
      ]);
      const { markdown: profileMarkdown, profile, issues: profileIssues } = profileInfo;

      if (!activeMeta || !analysis) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  hasActiveDataset: false,
                  workbenchLanguage: store.lang,
                  message:
                    "No CSV is loaded in the workbench. Upload one in the side panel, or run scripts/analyze_csv.py on a local file path.",
                  profileMarkdown,
                  profile,
                  profileIssues,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      const [briefing, monthlyReview, metricCatalog] = await Promise.all([
        store.readBriefing(activeMeta.id),
        store.readReview(activeMeta),
        store.metricCatalog(),
      ]);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                hasActiveDataset: true,
                workbenchLanguage: store.lang,
                hasBriefing: Boolean(briefing),
                requestedPersona: args.persona ?? null,
                requestedFocusAreas: args.focusAreas ?? [],
                activeDataset: activeMeta,
                profileMarkdown,
                profile,
                profileIssues,
                analysis,
                monthlyReview,
                metricCatalog,
                recentInsights: state.insights.slice(0, 5).map((i) => ({
                  id: i.id,
                  persona: i.persona,
                  title: i.title,
                  summary: i.summary,
                  createdAt: i.createdAt,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    "fitnmeal_save_insight",
    {
      title: "Save Coaching Insight to Workbench",
      description:
        "Saves the agent's coaching insight and suggested follow-up questions to the workbench, in workbenchLanguage. Then call open_fitnmeal_workbench(tab='insights') to show the card in the open side panel right away.",
      inputSchema: z.object({
        persona: z.enum(["trainer", "nutrition", "overview"]),
        title: z.string().describe("A title that reads at a glance"),
        summary: z.string().describe("2–3 sentence summary"),
        highlights: z.array(z.string()).min(1).max(6).describe("3–5 key-point bullets"),
        markdown: z.string().describe("The full coaching text with specific numbers and prescriptions"),
        followUpQuestions: z
          .array(z.string())
          .min(1)
          .max(5)
          .describe("2–4 suggested questions the user could ask next about this result"),
        contextSnippet: z
          .string()
          .optional()
          .describe("Summary of key numbers and hypotheses attached as chat context for follow-up questions"),
        commitments: z
          .array(CommitmentInputSchema)
          .max(3)
          .optional()
          .describe(
            "1–3 measurable commitment proposals for next month, only with metricCatalog metrics. Saved as proposed; the user picks which to keep in the workbench. Saved only for the latest month's data.",
          ),
      }),
    },
    async (args: {
      persona: PersonaId;
      title: string;
      summary: string;
      highlights: string[];
      markdown: string;
      followUpQuestions: string[];
      contextSnippet?: string;
      commitments?: JsonObject[];
    }) => {
      return store.runExclusive(async () => {
        const state = await store.readState();
        const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
        const snippet =
          args.contextSnippet?.trim() ||
          `[${args.persona}] ${args.title}\n${t("요약", "Summary")}: ${args.summary}\n${t("핵심", "Key points")}:\n${args.highlights.map((h) => `- ${h}`).join("\n")}`;

        const item: SavedInsight = {
          id: `ins-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`,
          datasetId: activeMeta?.id ?? null,
          datasetFilename: activeMeta?.filename ?? null,
          persona: args.persona,
          title: args.title,
          summary: args.summary,
          highlights: args.highlights,
          markdown: args.markdown,
          followUpQuestions: args.followUpQuestions,
          contextSnippet: snippet,
          createdAt: new Date().toISOString(),
        };

        // Save commitment proposals before publishing the insight ID to state.json so lightweight
        // insight-ID polling never reads the new insight before its proposals are on disk.
        const notes: string[] = [];
        if (args.commitments?.length) {
          const review = await store.readReview(activeMeta);
          if (!activeMeta?.month || !review || review.error) {
            notes.push("The active dataset has no monthly record, so the commitment proposals weren't saved.");
          } else if (review.is_latest_month === false) {
            const latest = (review.history_months as string[] | undefined)?.at(-1);
            notes.push(`Commitment proposals are only saved from the latest month's data (${latest}); these weren't saved.`);
          } else {
            const items = args.commitments.map((c) => ({ ...c, persona: args.persona, insightId: item.id }));
            const { added, errors } = await store.proposeCommitments(items, activeMeta.month);
            if (added.length) {
              notes.push(`Saved ${added.length} commitment proposal(s); the user picks which to keep in the workbench.`);
            }
            for (const e of errors) {
              const idx = typeof e.index === "number" ? ` #${e.index + 1}` : "";
              notes.push(`Commitment proposal${idx} rejected: ${String(e.error)}`);
            }
          }
        }

        const latestState = await store.readState();
        latestState.insights = [item, ...latestState.insights].slice(0, 20);
        await store.writeState(latestState);

        return {
          content: [
            {
              type: "text" as const,
              text: [
                `Insight '${item.title}' saved to the workbench (id: ${item.id}). Call open_fitnmeal_workbench(tab="insights") to update the side panel right away.`,
                ...notes,
              ].join("\n"),
            },
          ],
        };
      });
    },
  );

  server.registerTool(
    "fitnmeal_get_history",
    {
      title: "Get Fit&Meal Monthly History",
      description:
        "Returns multi-month metric trends and past commitments from the saved monthly records. Use it for questions like 'How did my shoulder 1RM go over the last 3 months?' or 'How many commitments did I keep?'. Metric IDs follow metricCatalog.",
      inputSchema: z.object({
        months: z.number().int().min(1).max(24).optional().describe("최근 몇 달 (기본 6)"),
        metrics: z
          .array(z.string())
          .max(12)
          .optional()
          .describe("Metric IDs (omit for weight, workouts, meal score, late-night snacks, note coverage)"),
      }),
    },
    async (args: { months?: number; metrics?: string[] }) => {
      try {
        const report = await store.historyReport(args.months, args.metrics);
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  );

  server.registerTool(
    "fitnmeal_save_briefing",
    {
      title: "Save AI Chart Briefing for Workbench Overview",
      description:
        "Saves to a CSV dataset the glance view's one-line conclusion and card lines (glance), and for the three detail tabs (workout, diet, weight) the per-section notes (explain: what · why · next) and coach conclusions (1–3). Write them in workbenchLanguage. Empty slots are filled with the workbench's rule-based text.",
      inputSchema: z.object({
        datasetId: z.string().optional().describe("Target dataset ID (omit for the active dataset)"),
        glance: GlanceSchema.optional().describe("The glance view's one-line conclusion and the weight, workout and diet card lines"),
        comprehensive: viewStorySchema(EXPLAIN_KEYS.comprehensive).describe(
          `Weight tab: conclusions + explain(${EXPLAIN_KEYS.comprehensive.join(", ")})`,
        ),
        workout: viewStorySchema(EXPLAIN_KEYS.workout).describe(`Workout tab: conclusions + explain(${EXPLAIN_KEYS.workout.join(", ")})`),
        diet: viewStorySchema(EXPLAIN_KEYS.diet).describe(`Diet tab: conclusions + explain(${EXPLAIN_KEYS.diet.join(", ")})`),
      }),
    },
    async (args: {
      datasetId?: string;
      glance?: GlanceBriefing;
      comprehensive: ViewStoryBundle;
      workout: ViewStoryBundle;
      diet: ViewStoryBundle;
    }) => {
      return store.runExclusive(async () => {
        const state = await store.readState();
        const targetId = args.datasetId || state.activeDatasetId;
        if (!targetId) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: "There's no active dataset, so the briefing can't be saved." }],
          };
        }
        // Keep only the section keys each tab renders, and say which ones were dropped.
        const ignored: string[] = [];
        const clean = (view: keyof typeof EXPLAIN_KEYS, story: ViewStoryBundle): ViewStoryBundle => {
          if (!story.explain) return story;
          const allowed = EXPLAIN_KEYS[view] as readonly string[];
          const explain = Object.fromEntries(
            Object.entries(story.explain).filter(([k]) => {
              if (allowed.includes(k)) return true;
              ignored.push(`${view}.${k}`);
              return false;
            }),
          );
          return { ...story, explain };
        };
        const saved = await store.writeBriefing(
          targetId,
          {
            comprehensive: clean("comprehensive", args.comprehensive),
            workout: clean("workout", args.workout),
            diet: clean("diet", args.diet),
          },
          args.glance,
        );
        return {
          content: [
            {
              type: "text",
              text: [
                `AI briefing saved for dataset ${saved.datasetId}. The workbench UI updates automatically.`,
                ignored.length ? `Unknown explain keys were ignored: ${ignored.join(", ")}` : "",
              ]
                .filter(Boolean)
                .join("\n"),
            },
          ],
        };
      });
    },
  );
}
