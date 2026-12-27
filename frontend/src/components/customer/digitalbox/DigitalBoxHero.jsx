import { useState } from 'react';
import { Copy, FileText } from 'lucide-react';

function Metric({ label, children }) {
  return (
    <div className="bg-black/20 p-3 rounded-xl border border-white/5">
      <p className="text-[10px] text-emerald-300/90 font-semibold uppercase tracking-wider">{label}</p>
      <div className="mt-1">{children}</div>
    </div>
  );
}

export default function DigitalBoxHero({ digitalBox, profile, onOpenCertificate, showToast }) {
  const activated = digitalBox?.activated !== false;
  const boxNumber = activated ? (digitalBox?.boxNumber || 'Allocating…') : 'Not activated';
  const postcode = digitalBox?.activePostcode || profile?.postcode || 'Not set';
  const verified = Boolean(digitalBox?.isGroundTruthVerified);
  const daysRemaining = activated ? (digitalBox?.daysRemaining ?? 0) : 0;
  const moveCount = (digitalBox?.relocations || []).length;
  const certificate = digitalBox?.certificate || null;

  const [manual, setManual] = useState(false);
  const copyBoxNumber = async () => {
    if (!digitalBox?.boxNumber) {
      showToast('You have not activated a Digital P.O. Box yet.', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(digitalBox.boxNumber);
      setManual(false);
      showToast('Digital P.O. Box number copied');
    } catch {
      setManual(true);
    }
  };

  return (
    <section className="relative overflow-hidden rounded-3xl bg-[#062419] text-white shadow-xl">
      <div className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full bg-emerald-500/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-28 -left-16 w-72 h-72 rounded-full bg-emerald-300/10 blur-3xl" />

      <div className="relative z-10 p-6 sm:p-8 flex flex-col lg:flex-row gap-8 lg:items-center">
        <div className="w-full lg:max-w-lg mx-auto shrink-0 bg-white/10 backdrop-blur-md border border-white/20 p-5 rounded-2xl text-center shadow-lg">
          <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-300">
            Your Digital P.O. Box Number
          </span>
          <span className="block text-2xl font-mono font-black text-white my-2 tracking-wider break-all">
            {boxNumber}
          </span>
          {manual && <label className="block mb-3 text-sm" role="status">Select the number to copy it manually
            <input readOnly value={boxNumber} onFocus={e => e.target.select()} autoFocus className="w-full rounded-lg px-3 py-2 text-slate-900" />
          </label>}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={!digitalBox?.boxNumber} onClick={copyBoxNumber}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[10px] font-bold border border-emerald-400/30 flex items-center gap-1 transition cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              Copy Box Number
            </button>
            {certificate && (
              <button
                type="button"
                onClick={onOpenCertificate}
                className="px-2.5 py-1.5 rounded-lg bg-white/20 hover:bg-white/30 text-white text-[10px] font-bold border border-white/30 flex items-center gap-1 transition cursor-pointer"
              >
                <FileText className="w-3 h-3" />
                Certificate
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="relative z-10 grid grid-cols-1 min-[350px]:grid-cols-2 lg:grid-cols-4 gap-3 px-6 sm:px-8 pb-6 sm:pb-8">
        <Metric label="Postcode">
          <p className="text-sm font-mono font-black text-white break-words">
            {postcode.split('-').map((part, index, parts) => (
              <span key={index} className="inline-block">
                {part}{index < parts.length - 1 ? '-' : ''}
              </span>
            ))}
          </p>
        </Metric>
        <Metric label="Address Verification">
          <p className={`text-xs font-bold ${verified ? 'text-emerald-300' : 'text-emerald-100/80'}`}>
            {verified ? 'Ground-Truth Verified' : 'Registry Verified'}
          </p>
        </Metric>
        <Metric label="Subscription">
          <p className="text-xs font-bold text-white">
            {activated ? `${daysRemaining} days remaining` : 'Not subscribed'}
          </p>
        </Metric>
        <Metric label="Recorded Moves">
          <p className="text-xs font-bold text-white">
            {moveCount} relocation{moveCount === 1 ? '' : 's'}
          </p>
        </Metric>
      </div>
      <p className="px-6 pb-6 text-sm text-emerald-100">Use your box number for deliveries. Keep your forwarding address and verification up to date when you move.</p>
    </section>
  );
}