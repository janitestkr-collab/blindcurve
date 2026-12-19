interface IconProps {
  className?: string
}

export function BlindCurveMark({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      width="32"
      height="32"
    >
      <rect width="32" height="32" rx="7" fill="var(--color-dark-cta)" />
      <path
        d="M6.5 23.5H11.5L14.5 14.5L25.5 8.5"
        stroke="var(--color-brand-gold-soft)"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6.5 23.5C11.2 22.8 14.5 17.6 18.2 14.2C20.8 11.8 23.1 11.4 25.5 11.4"
        stroke="var(--color-brand-gold)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function ArrowRightIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width="15"
      height="15"
    >
      <path
        d="M3.2 8H12.8M9 4.2L12.8 8L9 11.8"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ChevronRightIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width="16"
      height="16"
    >
      <path
        d="M6 3.5L10.5 8L6 12.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function LockIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      width="16"
      height="16"
    >
      <rect
        x="3.5"
        y="8"
        width="11"
        height="7.5"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M6 8V5.8C6 4.1 7.3 2.8 9 2.8C10.7 2.8 12 4.1 12 5.8V8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function EyeIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      width="16"
      height="16"
    >
      <path
        d="M1.8 9C3.3 5.8 5.9 4.2 9 4.2C12.1 4.2 14.7 5.8 16.2 9C14.7 12.2 12.1 13.8 9 13.8C5.9 13.8 3.3 12.2 1.8 9Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="9" cy="9" r="2.2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

export function KeyIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      width="16"
      height="16"
    >
      <circle cx="6.2" cy="11.8" r="3" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M8.5 9.5L15 3M12.8 5.2L14.5 6.9M10.8 7.2L12.5 8.9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function CloseIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      width="18"
      height="18"
    >
      <path
        d="M4.5 4.5L13.5 13.5M13.5 4.5L4.5 13.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function ShuffleIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width="15"
      height="15"
    >
      <path
        d="M2.5 4.5H5.5L10.5 11.5H13.5M11.5 9.5L13.5 11.5L11.5 13.5M2.5 11.5H5.5L7.2 9.1M9.2 6.3L10.5 4.5H13.5M11.5 2.5L13.5 4.5L11.5 6.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function CheckCircleIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width="15"
      height="15"
    >
      <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M5.4 8.2L7.1 9.9L10.8 6.1"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function AlertIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width="15"
      height="15"
    >
      <path
        d="M8 2.2L14.2 13.2H1.8L8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M8 6.2V9.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11.4" r="0.75" fill="currentColor" />
    </svg>
  )
}

export function UserActorIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width="16"
      height="16"
    >
      <circle cx="8" cy="5.5" r="2.5" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M3.2 13.4C3.9 10.9 5.7 9.8 8 9.8C10.3 9.8 12.1 10.9 12.8 13.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function DownloadIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width="15"
      height="15"
    >
      <path
        d="M8 2.5V10.5M5 7.8L8 10.8L11 7.8M2.8 13.2H13.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function CopyIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width="14"
      height="14"
    >
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M10.5 5.5V3.5C10.5 2.9 10.1 2.5 9.5 2.5H3.5C2.9 2.5 2.5 2.9 2.5 3.5V9.5C2.5 10.1 2.9 10.5 3.5 10.5H5.5"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  )
}
