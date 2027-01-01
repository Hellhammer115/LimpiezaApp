import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Animated, Easing, Platform, StyleSheet } from "react-native";

/** Must match the expo-splash-screen backgroundColor in app.json. */
const BACKGROUND = "#ffffff";
/** Keep the logo up at least this long so it registers, even on fast starts. */
const MIN_VISIBLE_MS = 1200;
const FADE_MS = 400;
// splash-logo.png is 579×587.
const LOGO_ASPECT = 579 / 587;

interface Props {
  /** True once the app can render its first real screen. */
  ready: boolean;
  /** Called after the fade-out; the parent unmounts the splash. */
  onDone: () => void;
}

/**
 * VIEW — full-screen startup splash with the logo at full size. The native
 * splash can't do this: Expo Go ignores it, and Android 12+ only shows a
 * small icon inside a circle. This overlay takes over from the native
 * splash (same white background, so the handoff is seamless), waits for
 * `ready` and a minimum display time, then fades out.
 */
export function AppSplash({ ready, onDone }: Props) {
  const [opacity] = useState(() => new Animated.Value(1));
  const [scale] = useState(() => new Animated.Value(0.92));
  const [minElapsed, setMinElapsed] = useState(false);
  const useNativeDriver = Platform.OS !== "web";

  useEffect(() => {
    Animated.timing(scale, {
      toValue: 1,
      duration: 700,
      easing: Easing.out(Easing.cubic),
      useNativeDriver,
    }).start();
    const timer = setTimeout(() => setMinElapsed(true), MIN_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [scale, useNativeDriver]);

  useEffect(() => {
    if (!ready || !minElapsed) return;
    Animated.timing(opacity, {
      toValue: 0,
      duration: FADE_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver,
    }).start(({ finished }) => {
      if (finished) onDone();
    });
  }, [ready, minElapsed, opacity, onDone, useNativeDriver]);

  return (
    <Animated.View
      // Don't swallow taps on the screen underneath while fading out.
      pointerEvents={minElapsed && ready ? "none" : "auto"}
      style={[styles.container, { opacity }]}
      accessibilityLabel="Cargando"
    >
      <Animated.View style={[styles.logoBox, { transform: [{ scale }] }]}>
        <Image
          source={require("@/assets/images/splash-logo.png")}
          style={styles.logo}
          contentFit="contain"
          accessibilityLabel="Quimai"
        />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1000,
    elevation: 1000,
    backgroundColor: BACKGROUND,
    alignItems: "center",
    justifyContent: "center",
  },
  logoBox: {
    width: "72%",
    maxWidth: 380,
    aspectRatio: LOGO_ASPECT,
  },
  logo: { width: "100%", height: "100%" },
});
