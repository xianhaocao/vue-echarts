import {
  defineComponent,
  shallowRef,
  toRefs,
  watch,
  computed,
  inject,
  onMounted,
  onBeforeUnmount,
  h,
  nextTick,
  watchEffect,
  toValue,
} from "vue";
import { init as initChart } from "echarts/core";
import type { EChartsOption } from "echarts";

import {
  usePublicAPI,
  useAutoresize,
  autoresizeProps,
  useLoading,
  loadingProps,
  useSlotOption,
} from "./composables";
import type { PublicMethods, SlotsTypes } from "./composables";
import { isOn, omitOn, warn } from "./utils";
import { register, TAG_NAME } from "./wc";
import { planUpdate } from "./update";
import type { Signature, UpdatePlan } from "./update";
import { throttle } from "echarts/core";

import type { PropType, InjectionKey } from "vue";
import type {
  EChartsType,
  SetOptionType,
  Option,
  Theme,
  ThemeInjection,
  InitOptions,
  InitOptionsInjection,
  UpdateOptions,
  UpdateOptionsInjection,
  Emits,
  OptionWithOptimization,
} from "./types";
import type { EChartsElement } from "./wc";

import "./style.ts";

const wcRegistered = register();

export const THEME_KEY: InjectionKey<ThemeInjection> = Symbol();
export const INIT_OPTIONS_KEY: InjectionKey<InitOptionsInjection> = Symbol();
export const UPDATE_OPTIONS_KEY: InjectionKey<UpdateOptionsInjection> =
  Symbol();
export { LOADING_OPTIONS_KEY } from "./composables";

export default defineComponent({
  name: "Echarts",
  inheritAttrs: false,
  props: {
    option: Object as PropType<Option>,
    theme: {
      type: [Object, String] as PropType<Theme>,
    },
    initOptions: Object as PropType<InitOptions>,
    updateOptions: Object as PropType<UpdateOptions>,
    group: String,
    manualUpdate: Boolean,
    ...autoresizeProps,
    ...loadingProps,
  },
  emits: {} as unknown as Emits,
  slots: Object as SlotsTypes,
  setup(props, { attrs, expose, slots }) {
    const root = shallowRef<EChartsElement>();
    const chart = shallowRef<EChartsType>();
    const defaultTheme = inject(THEME_KEY, null);
    const defaultInitOptions = inject(INIT_OPTIONS_KEY, null);
    const defaultUpdateOptions = inject(UPDATE_OPTIONS_KEY, null);

    const { autoresize, manualUpdate, loading, loadingOptions } = toRefs(props);

    const realTheme = computed(() => props.theme || toValue(defaultTheme));
    const realInitOptions = computed(
      () => props.initOptions || toValue(defaultInitOptions) || undefined,
    );
    const realUpdateOptions = computed(
      () => props.updateOptions || toValue(defaultUpdateOptions),
    );
    const nonEventAttrs = computed(() => omitOn(attrs));
    const nativeListeners: Record<string, unknown> = {};

    const listeners: Map<{ event: string; once?: boolean; zr?: boolean }, any> =
      new Map();

    const { teleportedSlots, patchOption } = useSlotOption(slots, () => {
      if (!manualUpdate.value && props.option && chart.value) {
        applyOption(chart.value, props.option);
      }
    });

    let lastSignature: Signature | undefined;
  let throttleTimeout: number | undefined;
  let batchQueue: { option: OptionWithOptimization; override?: UpdateOptions }[] = [];
  let batchInterval: number | undefined;

    function resolveUpdateOptions(plan?: UpdatePlan, original?: UpdateOptions): UpdateOptions {
      const result: UpdateOptions = {};

      if (original) {
        if (original.notMerge !== undefined) {
          result.notMerge = original.notMerge;
        }
        if (original.lazyUpdate !== undefined) {
          result.lazyUpdate = original.lazyUpdate;
        }
        if (original.replaceMerge) {
          result.replaceMerge = [...original.replaceMerge];
        }
      }

      const replacements = (plan?.replaceMerge ?? []).filter(
        (key): key is string => key != null,
      );
      if (replacements.length > 0) {
        result.replaceMerge = [...new Set([...(result.replaceMerge ?? []), ...replacements])];
      }

      // Only set notMerge if it's explicitly set in the plan and not already in original
      if (plan?.notMerge !== undefined && original?.notMerge === undefined) {
        result.notMerge = plan.notMerge;
      }

      return result;
    }

    function applyOption(
  instance: EChartsType,
  option: OptionWithOptimization,
  override?: UpdateOptions,
  manual = false,
) {
  const patched = patchOption(option);

  if (manual) {
    const manualUpdateOptions = override ? { ...override } : {};
    // Remove notMerge if it's not explicitly set
    if (manualUpdateOptions.notMerge === undefined) {
      delete manualUpdateOptions.notMerge;
    }
    instance.setOption(patched, manualUpdateOptions);
    lastSignature = undefined;
    return;
  }

  // Get update options (merge from realUpdateOptions and override)
  let updateOptions: UpdateOptions = {};

  if (realUpdateOptions.value) {
    if (realUpdateOptions.value.notMerge !== undefined) {
      updateOptions.notMerge = realUpdateOptions.value.notMerge;
    }
    if (realUpdateOptions.value.lazyUpdate !== undefined) {
      updateOptions.lazyUpdate = realUpdateOptions.value.lazyUpdate;
    }
    if (realUpdateOptions.value.replaceMerge) {
      updateOptions.replaceMerge = [...realUpdateOptions.value.replaceMerge];
    }
  }

  if (override) {
    if (override.notMerge !== undefined) {
      updateOptions.notMerge = override.notMerge;
    }
    if (override.lazyUpdate !== undefined) {
      updateOptions.lazyUpdate = override.lazyUpdate;
    }
    if (override.replaceMerge) {
      updateOptions.replaceMerge = [...override.replaceMerge];
    }
  }

  // Apply animation options if provided
  let optionWithAnimation = patched;
  if (updateOptions.animation) {
    const { duration, easing, delay } = updateOptions.animation;
    // Add animation settings to the option
    optionWithAnimation = {
      ...patched,
      animationDuration: duration,
      animationEasing: easing,
      animationDelay: delay
    };
  }

  // Handle throttling for frequent updates
  if (updateOptions.throttle || option.optimization?.throttle?.enabled) {
    const throttleOptions = option.optimization?.throttle || {};
    const delay = throttleOptions.delay || 100;
    if (throttleTimeout) {
      clearTimeout(throttleTimeout);
    }
    throttleTimeout = setTimeout(() => {
      const planned = planUpdate(
        lastSignature,
        optionWithAnimation as unknown as EChartsOption,
      );

      let updateOpts = resolveUpdateOptions(planned.plan, updateOptions);
      // Remove notMerge if it's not explicitly set in updateOptions and not set in plan
      if (updateOptions.notMerge === undefined && planned.plan?.notMerge !== true) {
        delete updateOpts.notMerge;
      }
      // Add intelligent merging logic
      if (updateOpts.notMerge !== true && !updateOpts.replaceMerge) {
        // If notMerge is false and no replaceMerge is specified, use intelligent merging
        // This will merge the new option with the existing one, preserving unchanged properties
        updateOpts.merge = true;
      }
      instance.setOption(planned.option, updateOpts);
      lastSignature = planned.signature;
      throttleTimeout = undefined;
    }, delay);
    return;
  }

  // Handle batch updates
  if (updateOptions.batch || option.optimization?.batchUpdate?.enabled) {
    const batchOptions = option.optimization?.batchUpdate || {};
    const batchSize = batchOptions.batchSize || 10;
    const interval = batchOptions.interval || 100;
    
    // Add to batch queue
    batchQueue.push({ option: optionWithAnimation, override: updateOptions });
    
    // Start batch processing if not already started
    if (!batchInterval) {
      batchInterval = window.setInterval(() => {
        if (batchQueue.length === 0) {
          window.clearInterval(batchInterval);
          batchInterval = undefined;
          return;
        }
        
        // Process next batch
        const batch = batchQueue.shift();
        if (batch) {
          const planned = planUpdate(
            lastSignature,
            batch.option as unknown as EChartsOption,
          );
          
          const updateOpts = resolveUpdateOptions(planned.plan, updateOptions);
          instance.setOption(planned.option, updateOpts);
          lastSignature = planned.signature;
        }
      }, interval);
    }
    
    return;
  }

  // Handle throttling for frequent updates
  if (updateOptions.throttle) {
    if (throttleTimeout) {
      window.clearTimeout(throttleTimeout);
    }
    
    throttleTimeout = window.setTimeout(() => {
      const planned = planUpdate(
        lastSignature,
        optionWithAnimation as unknown as EChartsOption,
      );
      
      const updateOpts = resolveUpdateOptions(planned.plan, updateOptions);
      instance.setOption(planned.option, updateOpts);
      lastSignature = planned.signature;
      throttleTimeout = undefined;
    }, updateOptions.throttle);
    
    return;
  }

  // Normal update
  const planned = planUpdate(
    lastSignature,
    optionWithAnimation as unknown as EChartsOption,
  );

  let updateOpts = resolveUpdateOptions(planned.plan, updateOptions);
  // Remove notMerge if it's not explicitly set in updateOptions and not set in plan
  if (updateOptions.notMerge === undefined && planned.plan?.notMerge !== true) {
    delete updateOpts.notMerge;
  }
  // Add intelligent merging logic
  if (updateOpts.notMerge !== true && !updateOpts.replaceMerge) {
    // If notMerge is false and no replaceMerge is specified, use intelligent merging
    // This will merge the new option with the existing one, preserving unchanged properties
    updateOpts.merge = true;
  }
  instance.setOption(planned.option, updateOpts);
  lastSignature = planned.signature;
}

    // We are converting all `on<Event>` props and collect them into `listeners` so that
    // we can bind them to the chart instance later.
    // For `onNative:<event>` props, we just strip the `Native:` part and collect them into
    // `nativeListeners` so that we can bind them to the root element directly.
    Object.keys(attrs)
      .filter((key) => isOn(key))
      .forEach((key) => {
        // Collect native DOM events
        if (key.indexOf("Native:") === 2) {
          // onNative:click -> onClick
          const nativeKey = `on${key.charAt(9).toUpperCase()}${key.slice(10)}`;

          nativeListeners[nativeKey] = attrs[key];
          return;
        }

        // onClick    -> c + lick
        // onZr:click -> z + r:click
        let event = key.charAt(2).toLowerCase() + key.slice(3);

        let zr: boolean | undefined;
        if (event.indexOf("zr:") === 0) {
          zr = true;
          event = event.substring(3);
        }

        let once: boolean | undefined;
        if (event.substring(event.length - 4) === "Once") {
          once = true;
          event = event.substring(0, event.length - 4);
        }

        listeners.set({ event, zr, once }, attrs[key]);
      });

    function init() {
      if (!root.value) {
        return;
      }

      const instance = (chart.value = initChart(
        root.value,
        realTheme.value,
        realInitOptions.value,
      ));

      if (props.group) {
        instance.group = props.group;
      }

      listeners.forEach((handler, { zr, once, event }) => {
        if (!handler) {
          return;
        }

        const target = zr ? instance.getZr() : instance;

        if (once) {
          const raw = handler;
          let called = false;

          handler = (...args: any[]) => {
            if (called) {
              return;
            }
            called = true;
            raw(...args);
            target.off(event, handler);
          };
        }

        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore EChartsType["on"] is not compatible with ZRenderType["on"]
        // but it's okay here
        target.on(event, handler);
      });

      function resize() {
        if (instance && !instance.isDisposed()) {
          instance.resize();
        }
      }

      function commit() {
        const { option } = props;

        if (manualUpdate.value) {
          if (option) {
            applyOption(instance, option, undefined, true);
          }
          return;
        }

        if (option) {
          applyOption(instance, option);
        }
      }

      if (autoresize.value) {
        // Try to make chart fit to container in case container size
        // is changed synchronously or in already queued microtasks
        nextTick(() => {
          resize();
          commit();
        });
      } else {
        commit();
      }
    }
    const setOption: SetOptionType = (
    option,
    notMerge,
    lazyUpdate?: boolean,
  ) => {
    if (!props.manualUpdate) {
      warn("`setOption` is only available when `manual-update` is `true`.");
      return;
    }

    const updateOptions = 
      typeof notMerge === "boolean" ? { notMerge, lazyUpdate } : notMerge;

    if (!chart.value) {
      return;
    }

    applyOption(chart.value, option as OptionWithOptimization, updateOptions ?? undefined, true);
  };

    function cleanup() {
    if (chart.value) {
      chart.value.dispose();
      chart.value = undefined;
    }
    lastSignature = undefined;
    
    // Clean up timers and queues
    if (throttleTimeout) {
      window.clearTimeout(throttleTimeout);
      throttleTimeout = undefined;
    }
    
    if (batchInterval) {
      window.clearInterval(batchInterval);
      batchInterval = undefined;
    }
    
    batchQueue = [];
  }

    watch(
      () => props.option,
      (option) => {
        if (!option) {
          lastSignature = undefined;
          return;
        }

        if (manualUpdate.value) {
          warn(
            "`option` prop changes are ignored when `manual-update` is `true`.",
          );
          return;
        }

        if (!chart.value) {
          return;
        }

        applyOption(chart.value, option);
      },
      { deep: true },
    );

    watch(
      [manualUpdate, realInitOptions],
      () => {
        cleanup();
        init();
      },
      {
        deep: true,
      },
    );

    watch(
      realTheme,
      (theme) => {
        chart.value?.setTheme(theme || {});
      },
      {
        deep: true,
      },
    );

    watchEffect(() => {
      if (props.group && chart.value) {
        chart.value.group = props.group;
      }
    });

    const publicApi = usePublicAPI(chart);

    useLoading(chart, loading, loadingOptions);

    useAutoresize(chart, autoresize, root);

    onMounted(() => {
      init();
    });

    onBeforeUnmount(() => {
      if (wcRegistered && root.value) {
        // For registered web component, we can leverage the
        // `disconnectedCallback` to dispose the chart instance
        // so that we can delay the cleanup after exsiting leaving
        // transition.
        root.value.__dispose = cleanup;
      } else {
        cleanup();
      }
    });

    const exposed = {
      setOption,
      root,
      chart,
    };
    expose({ ...exposed, ...publicApi });

    // While `expose()` exposes methods and properties to the parent component
    // via template refs at runtime, it doesn't contribute to TypeScript types.
    // This type casting ensures TypeScript correctly types the exposed members
    // that will be available when using this component.
    return (() =>
      h(
        TAG_NAME,
        {
          ...nonEventAttrs.value,
          ...nativeListeners,
          ref: root,
          class: ["echarts", nonEventAttrs.value.class],
        },
        teleportedSlots(),
      )) as unknown as typeof exposed & PublicMethods;
  },
});
