import { telHref } from "./orderStatusColors"

/**
 * A phone number (or any label, as children) that opens the phone dialer.
 * Clicks don't reach the row/card underneath. Plain text when there is no
 * dialable number.
 */
export default function PhoneLink({ phone, className = "", children }) {
  const href = telHref(phone)
  const content = children ?? phone
  if (!href) return <span className={className}>{content}</span>
  return (
    <a
      href={href}
      onClick={(e) => e.stopPropagation()}
      className={`${className} hover:underline`}
      title={`Call ${phone}`}
    >
      {content}
    </a>
  )
}
