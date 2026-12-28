import Link from 'next/link';

/** 18歳以上の確認の欄。文を変えたら、apps/backend/src/auth.ts の AGE_CONFIRMATION_VERSION も変える */
export function AgeConfirmField({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm leading-6 text-slate-300">
      <input
        type="checkbox"
        required
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-5 w-5 shrink-0 accent-cyan-500"
      />
      <span>
        18歳以上であり、
        <Link href="/privacy" target="_blank" className="text-cyan-400 underline hover:text-cyan-300">プライバシーポリシー</Link>
        を確認しました。
      </span>
    </label>
  );
}
