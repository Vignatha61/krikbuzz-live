interface DeliveryChipProps {
  chip: string;
  size?: 'sm' | 'md';
}

function getChipStyles(chip: string): { bg: string; label: string } {
  if (chip === 'W') {
    return { bg: 'bg-[#dc2626] text-white border-[#b91c1c] dark:border-[#ef4444]/60', label: 'Wicket' };
  }
  if (chip === '6') {
    return {
      bg: 'bg-[#1d75e8] dark:bg-[#2589ff] text-white border-[#1562c7] dark:border-[#5aa6ff]/60',
      label: 'Six runs',
    };
  }
  if (chip === '4') {
    return {
      bg: 'bg-[#0e9f6e] dark:bg-[#16c784] text-white dark:text-[#052318] border-[#0a7f54] dark:border-[#3ee09f]/70',
      label: 'Four runs',
    };
  }
  if (chip.startsWith('WD') || chip.startsWith('NB') || chip.endsWith('LB') || chip.endsWith('B')) {
    return {
      bg: 'bg-[#d97706] text-white border-[#b45309] dark:border-[#f59e0b]/60',
      label: `Extra ${chip}`,
    };
  }
  if (chip === '0') {
    return {
      bg: 'bg-[var(--kb-surface-2)] text-[var(--kb-text-muted)] border-[var(--kb-border)]',
      label: 'Dot ball',
    };
  }
  return {
    bg: 'bg-[var(--kb-surface-hover)] text-[var(--kb-text)] border-[var(--kb-border)]',
    label: `${chip} runs`,
  };
}

export function DeliveryChip({ chip, size = 'md' }: DeliveryChipProps) {
  const { bg, label } = getChipStyles(chip);
  const dimensions =
    size === 'sm'
      ? 'min-w-[28px] h-7 px-1.5 text-[11px]'
      : 'min-w-[34px] h-8 px-2 text-xs';

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-flex items-center justify-center rounded-md border font-mono font-semibold tabular-nums whitespace-nowrap shrink-0 select-none ${bg} ${dimensions}`}
    >
      {chip}
    </span>
  );
}
