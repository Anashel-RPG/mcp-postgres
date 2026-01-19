import { useI18n } from '../hooks/useI18n';

export function LoadingIndicator() {
  const { t } = useI18n();
  return (
    <div className="flex w-full mb-6 justify-start">
      <div className="max-w-[80%] flex flex-col items-start">
        <div className="px-6 py-4 relative shadow-sm bg-white/10 border border-white/10 backdrop-blur-md text-white rounded-t-[24px] rounded-br-[24px] rounded-bl-[4px]">
          <div className="flex items-center gap-3">
            <div className="loading-dots">
              <span></span>
              <span></span>
              <span></span>
            </div>
            <span className="text-white/60 text-sm">{t('chat.thinking')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
