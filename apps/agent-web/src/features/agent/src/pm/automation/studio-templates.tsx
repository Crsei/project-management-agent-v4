import { useState } from "react";
import { ArrowRight, Plug, Search, Sparkles } from "lucide-react";
import { Button } from "@pm/ui/base/button";
import { Input } from "@pm/ui/base/input";
import { automationCatalog, automationTemplateRecommended } from "../../../../../../../../packages/automation-resources/catalog";
import { pmAutomationCatalogSource } from "../../../../../../../../packages/automation-resources/pm-catalog";
import { useAgentText } from "../../i18n";
import { filterStudioTemplates } from "./studio-template-catalog";
import styles from "./studio-setup.module.css";
import { RadixSelect } from "@pm/ui/radix/radix-select"

type Props = { onSelect: (templateId: string) => void; onIntegrations?: () => void };
export function StudioTemplates({ onSelect, onIntegrations }: Props) {
  const t = useAgentText();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [trigger, setTrigger] = useState("");
  const categories = [...new Set(automationCatalog.map(template => template.category))].sort();
  const matched = filterStudioTemplates(automationCatalog, { query, category, trigger });
  const suggestedIds = new Set(automationCatalog.filter(template => automationTemplateRecommended(template)).map(template => template.id));
  const sections = [{ name: t("推荐", "Suggested"), items: matched.filter(template => suggestedIds.has(template.id)) }, { name: t("更多模板", "More templates"), items: matched.filter(template => !suggestedIds.has(template.id)) }];
  const clear = () => { setQuery(""); setCategory(""); setTrigger(""); };
  return <section className={styles.templates} aria-label={t("自动化模板", "Automation templates")}>
    <header className={styles.heading}><div><h1>{t("模板", "Templates")}</h1><p>{t("选择模板后查看用途与产出，再配置、试运行或启用。仅浏览不会创建会话、保存定义或运行。", "Choose a template to review its purpose and output before configuring, testing, or enabling. Browsing never creates a conversation, saves a definition, or starts a run.")}</p></div>{onIntegrations && <Button variant="outline" size="sm" onClick={onIntegrations}><Plug size={14} aria-hidden="true" />{t("连接设置", "Connections")}</Button>}</header>
    <div className={styles.search}><Search size={16} aria-hidden="true" /><Input aria-label={t("搜索模板", "Search templates")} placeholder={t("搜索模板…", "Search templates…")} value={query} onChange={event => setQuery(event.target.value)} /></div>
    <div className={styles.filters}><label>{t("分类", "Category")}<RadixSelect value={category} onChange={event => setCategory(event.target.value)}><option value="">{t("所有分类", "All categories")}</option>{categories.map(id => <option value={id} key={id}>{id}</option>)}</RadixSelect></label><label>{t("触发器", "Trigger")}<RadixSelect value={trigger} onChange={event => setTrigger(event.target.value)}><option value="">{t("所有触发器", "All triggers")}</option><option value="manual">{t("手动", "Manual")}</option><option value="cron">Cron</option><option value="event">{t("事件", "Event")}</option></RadixSelect></label><span>{matched.length} / {automationCatalog.length}</span></div>
    {!matched.length && <div className={styles.empty}><Search size={28} /><h2>{t("没有匹配的模板", "No matching templates")}</h2><Button variant="outline" onClick={clear}>{t("清除搜索与筛选", "Clear search and filters")}</Button></div>}
    {sections.filter(section => section.items.length > 0).map(section => <section key={section.name} className={styles.catalogSection}><h2><Sparkles size={16} aria-hidden="true" />{section.name}<span>{section.items.length}</span></h2><div className={styles.catalogGrid}>{section.items.map(template => <article key={template.id} className={styles.templateCard}>
      <h3>{template.name}</h3><p>{template.description}</p>
      <Button variant="outline" onClick={() => onSelect(template.id)}>{t("查看用途与设置", "View purpose and set up")}<ArrowRight size={14} aria-hidden="true" /></Button>
    </article>)}</div></section>)}
    <footer className={styles.provenance}><p>{pmAutomationCatalogSource.name} {pmAutomationCatalogSource.version} · {pmAutomationCatalogSource.runtime}</p></footer>
  </section>;
}
