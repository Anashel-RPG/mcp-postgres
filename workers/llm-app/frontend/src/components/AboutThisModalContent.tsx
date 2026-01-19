import { useModal } from '../context/ModalContext';
import { useI18n } from '../hooks/useI18n';

export function AboutThisModalContent({ isDarkMode }: { isDarkMode: boolean }) {
  const { closeAll } = useModal();
  const { t } = useI18n();

  const cardClass = [
    'rounded-2xl border p-5',
    isDarkMode ? 'bg-slate-950/30 border-slate-800' : 'bg-gray-50 border-gray-200',
  ].join(' ');

  const labelClass = `text-[10px] font-bold uppercase tracking-widest ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`;
  const headlineClass = `text-base font-bold ${isDarkMode ? 'text-slate-100' : 'text-gray-900'}`;
  const bodyClass = `${isDarkMode ? 'text-slate-200/80' : 'text-gray-700'} text-[13px] leading-6`;

  const pillClass = [
    'inline-flex items-center rounded-lg px-2 py-0.5 text-[12px] font-mono',
    isDarkMode ? 'bg-slate-800/60 text-slate-100' : 'bg-white text-gray-900',
    isDarkMode ? 'border border-slate-700/70' : 'border border-gray-200',
  ].join(' ');

  const tooltipClass = [
    'absolute left-1/2 -translate-x-1/2 top-full mt-2 z-20',
    'min-w-[220px] max-w-[280px]',
    'rounded-xl border px-3 py-2 text-[12px] leading-5 shadow-xl',
    'opacity-0 pointer-events-none transition-opacity duration-150',
    'group-hover:opacity-100 group-focus-within:opacity-100',
    isDarkMode ? 'bg-slate-950 text-slate-100 border-slate-700' : 'bg-white text-gray-900 border-gray-200',
  ].join(' ');

  const tooltipArrowClass = [
    'absolute left-1/2 -translate-x-1/2 -top-1',
    'w-2 h-2 rotate-45 border-l border-t',
    isDarkMode ? 'bg-slate-950 border-slate-700' : 'bg-white border-gray-200',
  ].join(' ');

  function ToolPill({ name, description }: { name: string; description: string }) {
    return (
      <span className="relative inline-flex group">
        <span className={pillClass} tabIndex={0} title={description} aria-label={`${name}: ${description}`}>
          {name}
        </span>
        <span className={tooltipClass} role="tooltip" aria-hidden="true">
          <span className={tooltipArrowClass} />
          <div className="font-semibold">{name}</div>
          <div className={`${isDarkMode ? 'text-slate-200/80' : 'text-gray-700'} mt-1`}>{description}</div>
        </span>
      </span>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className={cardClass}>
          <div className={labelClass}>{t('about.context_label')}</div>
          <div className={`${headlineClass} mt-1`}>{t('about.context_headline')}</div>
          <div className={`${bodyClass} mt-3`}>{t('about.context_body')}</div>
          <ul className={`${bodyClass} mt-2 list-disc pl-5 space-y-1`}>
            <li>
              <span className="font-semibold">{t('about.context_bullets.inspect_schema_title')}</span> {t('about.context_bullets.inspect_schema_tail')}
            </li>
            <li>
              {t('about.context_bullets.filtered_queries_prefix')}{' '}
              <span className="font-semibold">{t('about.context_bullets.filtered_queries_title')}</span>{' '}
              {t('about.context_bullets.filtered_queries_tail')}
            </li>
            <li>
              {t('about.context_bullets.real_aggregates_prefix')}{' '}
              <span className="font-semibold">{t('about.context_bullets.real_aggregates_title')}</span>{' '}
              {t('about.context_bullets.real_aggregates_tail')}
            </li>
          </ul>
          <div className={`${bodyClass} mt-3`}>
            {t('about.tools_used')}
            <span className="inline-flex flex-wrap gap-2 ml-2 align-middle">
              <ToolPill name="describe_source" description={t('about.tools.describe_source')} />
              <ToolPill name="scope" description={t('about.tools.scope')} />
              <ToolPill name="pivot" description={t('about.tools.pivot')} />
              <ToolPill name="view" description={t('about.tools.view')} />
              <ToolPill name="get_rows" description={t('about.tools.get_rows')} />
            </span>
          </div>
        </div>

        <div className={cardClass}>
          <div className={labelClass}>{t('about.demo_data_label')}</div>
          <div className={`${headlineClass} mt-1`}>{t('about.demo_data_headline')}</div>
          <div className={`${bodyClass} mt-3`}>{t('about.demo_data_body')}</div>
          <ul className={`${bodyClass} mt-3 list-disc pl-5 space-y-1`}>
            <li>
              <span className="font-semibold">{t('about.demo_data_stats.rows')}</span>: 2,135,260
            </li>
            <li>
              <span className="font-semibold">{t('about.demo_data_stats.columns')}</span>: 33
            </li>
            <li>
              <span className="font-semibold">{t('about.demo_data_stats.granularity')}</span>: {t('about.demo_data_stats.granularity_value')}
            </li>
            <li>
              <span className="font-semibold">{t('about.demo_data_stats.stored_in')}</span>: <span className={pillClass}>demo.discharges</span>
            </li>
          </ul>
        </div>
      </div>

      {/* Close is provided by the modal header */}
      <div className="hidden">
        <button type="button" onClick={closeAll}>
          Close
        </button>
      </div>
    </div>
  );
}

export default AboutThisModalContent;
