import React, { useLayoutEffect, useRef, useState } from 'react';

type ScaledDocumentPreviewProps = {
  children: React.ReactNode;
  className?: string;
};

/**
 * Proportionally scales wide print documents (such as A4 595px invoices) to fit
 * narrow phone/modal containers with zero horizontal clipping while preserving
 * accurate vertical scroll height.
 */
export function ScaledDocumentPreview({ children, className = '' }: ScaledDocumentPreviewProps) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ scale: number; width: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;

    const measure = () => {
      const availableWidth = outer.clientWidth;
      const contentWidth = inner.scrollWidth;
      const contentHeight = inner.scrollHeight;
      if (!availableWidth || !contentWidth || !contentHeight) return;
      const scale = contentWidth > availableWidth ? Math.max(0.25, availableWidth / contentWidth) : 1;
      setSize((prev) => {
        const nextWidth = Math.round(contentWidth * scale);
        const nextHeight = Math.round(contentHeight * scale);
        if (
          prev &&
          Math.abs(prev.scale - scale) < 0.002 &&
          prev.width === nextWidth &&
          prev.height === nextHeight
        ) {
          return prev;
        }
        return { scale, width: nextWidth, height: nextHeight };
      });
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [children]);

  return (
    <div ref={outerRef} data-scaled-doc-preview="" className={`w-full overflow-hidden ${className}`.trim()}>
      <div
        className="mx-auto"
        style={size ? { width: size.width, height: size.height } : undefined}
      >
        <div
          ref={innerRef}
          className="w-fit origin-top-left"
          style={size && size.scale < 1 ? { transform: `scale(${size.scale})` } : undefined}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
