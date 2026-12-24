import { useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Copy, Keyboard, Navigation } from 'lucide-react';
import { copyText } from '../../lib/shellActions';
import type { MosLang, MosTaskSolution } from '../../lib/mos/types';

export function MosSolutionCard({
  solution,
  lang = 'vi',
  compact = false,
  onCopy = copyText,
}: {
  solution: MosTaskSolution;
  lang?: MosLang;
  compact?: boolean;
  onCopy?: (value: string) => Promise<boolean>;
}) {
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const t = (vi: string, en: string) => (lang === 'en' ? en : vi);

  const handleCopy = async (value: string) => {
    setCopied((await onCopy(value)) ? 'copied' : 'failed');
    setTimeout(() => setCopied(null), 1500);
  };

  return (
    <div className={`mos-sol-card ${compact ? 'is-compact' : ''}`}>
      <div className="mos-sol-meta">
        <span className="mos-sol-path">
          <Navigation size={12} /> {solution.ribbonPath}
        </span>
        {solution.shortcut && (
          <span className="mos-sol-shortcut">
            <Keyboard size={12} /> <kbd>{solution.shortcut}</kbd>
          </span>
        )}
      </div>

      <ol className="mos-sol-steps">
        {solution.steps.map((step, index) => (
          <li key={step} className="mos-sol-step">
            <span className="mos-sol-num">{index + 1}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>

      {solution.formulaOrValue && (
        <div className="mos-sol-value-box">
          <div className="mos-sol-value-text">
            <span>{t('Đáp án / Công thức chuẩn', 'Answer / Reference formula')}</span>
            <code>{solution.formulaOrValue}</code>
          </div>
          <button
            type="button"
            className={`mos-sol-copy-btn ${copied === 'copied' ? 'is-copied' : ''}`}
            onClick={() => void handleCopy(solution.formulaOrValue!)}
          >
            {copied === 'copied' ? <><Check size={13} /> {t('Đã chép', 'Copied')}</> : copied === 'failed' ? <><AlertTriangle size={13} /> {t('Chưa chép được', 'Not copied')}</> : <><Copy size={13} /> {t('Sao chép', 'Copy')}</>}
          </button>
        </div>
      )}

      {solution.examTrap && (
        <div className="mos-sol-trap">
          <AlertTriangle size={14} style={{ flex: 'none', marginTop: 2 }} />
          <div>
            <strong>{t('Bẫy phòng thi MOS:', 'MOS exam trap:')}</strong> {solution.examTrap}
          </div>
        </div>
      )}

      <div className="mos-sol-verify">
        <CheckCircle2 size={14} style={{ flex: 'none', marginTop: 2 }} />
        <span><strong>{t('Tự kiểm tra:', 'Self-check:')}</strong> {solution.verifyTip}</span>
      </div>
    </div>
  );
}
