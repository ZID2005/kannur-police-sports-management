import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

const DEFAULT_WORDS = [
  'Synthetic Track',
  'Football Turf',
  'Parade Ground',
  'Badminton Court',
];

function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(' ');
}

interface PhraseChar {
  char: string;
  index: number;
}

interface PhraseSegment {
  key: string;
  isSpace: boolean;
  chars: PhraseChar[];
}

function segmentPhrase(phrase: string): PhraseSegment[] {
  const segments: PhraseSegment[] = [];
  let currentChars: PhraseChar[] = [];

  for (let i = 0; i < phrase.length; i += 1) {
    const char = phrase[i];
    if (char === ' ') {
      if (currentChars.length > 0) {
        segments.push({
          key: `word-${segments.length}`,
          isSpace: false,
          chars: currentChars,
        });
        currentChars = [];
      }
      segments.push({
        key: `space-${i}`,
        isSpace: true,
        chars: [{ char: '\u00A0', index: i }],
      });
    } else {
      currentChars.push({ char, index: i });
    }
  }

  if (currentChars.length > 0) {
    segments.push({
      key: `word-${segments.length}`,
      isSpace: false,
      chars: currentChars,
    });
  }

  return segments;
}

export interface FlipFadeTextProps {
  /** Array of words or multi-word phrases to cycle through. */
  words?: readonly string[];
  /** Interval between phrase transitions in milliseconds. */
  interval?: number;
  /** Additional classes for the outer wrapper container. */
  className?: string;
  /** Classes applied to the animated text (inherits font, tracking, and color when inline). */
  textClassName?: string;
  /** Duration of each letter's flip animation in seconds. */
  letterDuration?: number;
  /** Stagger delay between entering letters in seconds. */
  staggerDelay?: number;
  /** Stagger delay between exiting letters in seconds. */
  exitStaggerDelay?: number;
  /** Render inline inside headings without extra vertical min-height or flex centering. */
  inline?: boolean;
}

/**
 * 3D letter-by-letter flip & blur reveal rotator using Framer Motion.
 * Preserves spaces in multi-word phrases, keeps words intact when wrapping,
 * and falls back to a gentle crossfade when reduced motion is preferred.
 */
export function FlipFadeText({
  words = DEFAULT_WORDS,
  interval = 3200,
  className,
  textClassName,
  letterDuration = 0.35,
  staggerDelay = 0.03,
  exitStaggerDelay = 0.015,
  inline = false,
}: FlipFadeTextProps) {
  const shouldReduceMotion = Boolean(useReducedMotion());
  const [currentIndex, setCurrentIndex] = useState(0);

  const wordsCount = words.length;

  useEffect(() => {
    if (shouldReduceMotion) {
      setCurrentIndex(0);
      return;
    }
    if (wordsCount <= 1) return;

    const timer = window.setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % wordsCount);
    }, interval);

    return () => window.clearInterval(timer);
  }, [wordsCount, interval, shouldReduceMotion]);

  const safeIndex = shouldReduceMotion ? 0 : wordsCount > 0 ? currentIndex % wordsCount : 0;
  const currentWord = wordsCount > 0 ? words[safeIndex] : '';

  const segments = useMemo(() => segmentPhrase(currentWord), [currentWord]);

  if (wordsCount === 0) {
    return null;
  }

  const Wrapper = inline ? 'span' : 'div';

  const renderAnimatedChar = (item: PhraseChar) => (
    <motion.span
      key={item.index}
      aria-hidden="true"
      initial={{
        rotateX: 90,
        y: 8,
        opacity: 0,
      }}
      animate={{
        rotateX: 0,
        y: 0,
        opacity: 1,
        transition: {
          duration: letterDuration,
          delay: item.index * staggerDelay,
          ease: [0.16, 1, 0.3, 1],
        },
      }}
      exit={{
        rotateX: -90,
        y: -8,
        opacity: 0,
        transition: {
          duration: letterDuration,
          delay: item.index * exitStaggerDelay,
          ease: [0.4, 0, 1, 1],
        },
      }}
      style={{
        backfaceVisibility: 'hidden',
        WebkitBackfaceVisibility: 'hidden',
        willChange: 'transform, opacity',
      }}
      className={cn('inline-block', textClassName)}
    >
      {item.char}
    </motion.span>
  );

  return (
    <Wrapper
      className={cn(
        inline
          ? 'inline-grid align-baseline min-h-[1.22em] leading-[inherit]'
          : 'grid place-items-center min-h-[200px]',
        className,
      )}
    >
      <span className="sr-only">{currentWord}</span>
      <span
        aria-hidden="true"
        className="col-start-1 row-start-1 invisible pointer-events-none select-none whitespace-nowrap"
      >
        {currentWord || '\u200B'}
      </span>
      <AnimatePresence mode="wait">
        {shouldReduceMotion ? (
          <motion.span
            key={`reduced-${safeIndex}-${currentWord}`}
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: Math.min(0.28, letterDuration), ease: 'easeInOut' }}
            className={cn('col-start-1 row-start-1 inline-block', textClassName)}
          >
            {currentWord}
          </motion.span>
        ) : (
          <motion.span
            key={`flip-${safeIndex}-${currentWord}`}
            aria-hidden="true"
            className={cn('col-start-1 row-start-1 inline-block', !inline && 'text-center')}
          >
            {segments.map((segment) =>
              segment.isSpace ? (
                segment.chars.map((item) => renderAnimatedChar(item))
              ) : (
                <span
                  key={segment.key}
                  style={{ perspective: '1000px' }}
                  className="inline-block whitespace-nowrap"
                >
                  {segment.chars.map((item) => renderAnimatedChar(item))}
                </span>
              ),
            )}
          </motion.span>
        )}
      </AnimatePresence>
    </Wrapper>
  );
}

export default FlipFadeText;
