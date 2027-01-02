/** Zero-build package-local chunk; see docs/architecture.md. */
window.__ModuleLoader__.load({
	id: "@local/better-experience",
	chunk: "client.messages.js",
	factory: (require) => {
		// Native Markdown owns escaping; failure stays React plain text, never HTML.
		// Same display-ready reasoning text as DSH's own chat ReasoningRow.
		function reasoningText(text) {
			if (text[0] !== "<") return text;
			const start = "<signature>", end = "</signature>";
			if (start.startsWith(text)) return "";
			if (!text.startsWith(start)) return text;
			const boundary = text.indexOf(end, start.length);
			if (boundary < 0) return "";
			let from = boundary + end.length;
			while (from < text.length) {
				if (text[from] === "\n") from++;
				else if (text[from] === "\r" && text[from + 1] === "\n") from += 2;
				else break;
			}
			return text.slice(from);
		}
		function firstLine(text) {
			const newline = text.indexOf("\n");
			return newline === -1 ? text : text.slice(0, newline);
		}
		// The same header summary as the main chat: the latest paragraph whose
		// first line is complete, so partial tokens never flash in the title row.
		function latestCompletedParagraphFirstLine(text) {
			let summary = "", paragraphStart = 0;
			const separator = /\r?\n(?:[\t ]*\r?\n)+/g;
			while (true) {
				const next = separator.exec(text);
				const paragraphEnd = next === null ? text.length : next.index + next[0].indexOf("\n");
				const newline = text.indexOf("\n", paragraphStart);
				if (newline !== -1 && newline <= paragraphEnd) {
					const candidate = text.slice(paragraphStart, newline).trim();
					if (candidate !== "") summary = candidate;
				}
				if (next === null) return summary;
				paragraphStart = next.index + next[0].length;
			}
		}
		function createMessageRenderer({ h, React, MarkdownText: SharedMarkdown, DisclosureRow, ThinkIcon, TextShimmer }) {
			const MARKDOWN_LABELS = { code: { copyLabel: "复制", copiedLabel: "复制成功", toolbarLabels: { codeLabel: "代码块", wrapLabel: "自动换行", unwrapLabel: "取消自动换行" } }, footnotes: "脚注" };
			function reasoningContent(text, running, renderFactorySlot) {
				const fallback = SharedMarkdown ? h(SharedMarkdown, { text, streaming: running, labels: MARKDOWN_LABELS, variant: "compact" }) : h("div", { className: "dsh-btw-plain" }, text);
				return typeof renderFactorySlot === "function" ? renderFactorySlot("conversation.chat.reasoning.content", { text, running, labels: MARKDOWN_LABELS }, { fallback }) : fallback;
			}
			// A one-to-one copy of DSH's main-chat ReasoningRow: collapsed until
			// opened, the title row shows the streaming/settled first-line preview,
			// and the expanded body is the compact Markdown reasoning block.
			function ReasoningBlock({ text, running, title = "思考", prior, renderFactorySlot }) {
				const [manualOpen, setManualOpen] = React.useState(null);
				const open = manualOpen ?? false;
				const summary = (running ? latestCompletedParagraphFirstLine(text) : firstLine(text)).replaceAll("**", "");
				const preview = !open && summary !== "";
				const collapsedContent = [
					h("span", { key: "separator", className: "dsh-btw-think-separator", "data-shimmer-decoration": true, "aria-hidden": true }),
					h("span", { key: "preview", className: "dsh-btw-think-preview", "data-streaming": running || undefined },
						h("span", { className: "dsh-btw-think-preview-text" }, TextShimmer ? h(TextShimmer, null, summary) : summary)),
				];
				return h("div", { className: "dsh-btw-reasoning", "data-variant": "think", "data-state": running ? "running" : "ok", "data-prior": prior,
					"data-expanded": open || undefined, "data-preview": preview || undefined },
					running ? h("span", { className: "dsh-btw-visually-hidden" }, "运行中") : null,
					h(DisclosureRow, {
						rowClassName: "dsh-btw-think-row", leadingClassName: "dsh-btw-think-leading", titleClassName: "dsh-btw-think-title",
						icon: ThinkIcon ? h(ThinkIcon, { size: 14 }) : undefined, title, running, open,
						expandable: true, expandOnRowClick: true, onToggle: () => setManualOpen(!open), collapsedContent,
					}, open ? h("div", { className: "dsh-btw-think-body" }, reasoningContent(text, running, renderFactorySlot)) : undefined));
			}
			// Public MarkdownText owns parsing/escaping and code controls. No source
			// render slots, file paths, text interactions or raw HTML are fabricated.
			function messageView(message, key, selection = null, renderFactorySlot) {
				const user = message.role === "user", markdown = !user && !message.error && SharedMarkdown;
				const canThink = !user && !message.error;
				const visible = text => typeof text === "string" ? reasoningText(text) : "";
				const live = message.streaming ? visible(message.liveReasoning) : "";
				const rawBlocks = Array.isArray(message.reasoningBlocks) ? message.reasoningBlocks
					: typeof message.reasoning === "string" ? [message.reasoning] : [];
				const blocks = canThink ? rawBlocks.map(visible).filter(Boolean) : [];
				const waiting = message.streaming && !live && !blocks.length ? message.reasoningPreview : null;
				// During a retry gap, keep the previous thought in the same open
				// row. Move it to its own archive only when the next text arrives.
				const priors = canThink && Array.isArray(message.reasoningAttempts)
					? message.reasoningAttempts.map(a => ({ attemptId: a?.attemptId, text: visible(a?.text) })).filter(a => a.text) : [];
				const held = waiting?.attemptId ? priors.findIndex(a => a.attemptId === waiting.attemptId) + 1 : 0;
				const thought = live || (held ? priors[held - 1].text : visible(waiting?.text));
				function thoughtRow(key, text, running, prior) {
					const title = prior ? "第 " + prior + " 次思考" : "思考";
					return React?.useState && DisclosureRow
						? h(ReasoningBlock, { key, text, running, title, prior, renderFactorySlot })
						: h("details", { key, className: "dsh-btw-reasoning", "data-prior": prior },
							h("summary", null, prior ? title : "思考过程"), reasoningContent(text, running, renderFactorySlot));
				}
				const priorBlocks = priors.flatMap((a, i) => i + 1 === held ? []
					: [thoughtRow(`prior-${a.attemptId ?? i}`, a.text, false, i + 1)]);
				// One Think row per committed step, like the main chat transcript.
				const committedBlocks = blocks.map((text, i) => thoughtRow(`reasoning-${i}`, text, false));
				const reads = user && Array.isArray(message.context?.reads)
					? message.context.reads.filter((r) => r && typeof r.text === "string" && r.text) : [];
				return h("div", { className: "dsh-btw-msg " + (user ? "user" : "agent") + (message.error ? " error" : ""), key },
					selection,
					priorBlocks.length ? priorBlocks : null,
					committedBlocks.length ? committedBlocks : null,
					canThink && thought ? thoughtRow("current-reasoning", thought, live ? !!message.liveReasoningRunning : false, held || undefined) : null,
					h("div", { className: user ? "dsh-btw-bubble" : "dsh-btw-prose" + (markdown ? "" : " dsh-btw-plain") },
						user && message.imageCount ? h("div", { style: { fontSize: "12px", opacity: 0.7, marginBottom: "2px" } }, "附图片 ×" + message.imageCount) : null,
						markdown ? h(SharedMarkdown, { text: message.text, streaming: !!message.streaming, labels: MARKDOWN_LABELS }) : message.text,
						message.streaming && !markdown ? h("span", { className: "dsh-btw-caret", "aria-hidden": true }) : null),
					user && message.context ? message.context.excerpts.length || reads.length
						? h("details", { className: "dsh-btw-context" },
							h("summary", null, "引用了 " + (message.context.excerpts.length + reads.length) + " 段"),
							...message.context.excerpts.map(({ seq, role, text }) => h("div", { key: seq, className: "dsh-btw-context-excerpt" },
								h("div", { className: "dsh-btw-context-source" }, role === "user" ? "你" : "助手"),
								h("div", null, text))),
							...reads.map((read, i) => h("div", { key: "read-" + i, className: "dsh-btw-context-excerpt" },
								h("div", { className: "dsh-btw-context-source" }, "补读 · " + (read.role === "user" ? "你" : "助手")),
								h("div", null, read.text))))
						: h("span", { className: "dsh-btw-context" }, message.context.limited ? "在搜索范围内未找到相关内容" : "未找到相关内容")
						: null);
			}
			return messageView;
		}
		return { createMessageRenderer };
	},
});
