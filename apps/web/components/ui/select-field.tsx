"use client";

import * as Select from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { Children, isValidElement, type ReactNode, type ComponentProps } from "react";

type Props = Pick<ComponentProps<typeof Select.Root>, "name" | "required" | "disabled" | "value" | "onValueChange"> & {
  label: string;
  children: ReactNode;
};

export function SelectField({label, children, value, onValueChange, required, ...props}: Props) {
  const options = Children.toArray(children).filter(isValidElement<ComponentProps<"option">>);
  const placeholder = options.find(item => item.props.value === "")?.props.children;
  // Radix reserves the empty string for clearing a selection.
  const encode = (raw: string) => raw === "" && !required ? ":empty:" : raw;
  return <Select.Root {...props} required={required} value={value === undefined ? undefined : encode(value)}
    defaultValue={value === undefined ? String(options[0]?.props.value ?? "") : undefined}
    onValueChange={next => onValueChange?.(next === ":empty:" ? "" : next)}>
    <Select.Trigger aria-label={label} className="select-trigger">
      <Select.Value placeholder={placeholder}/><Select.Icon asChild><ChevronDown size={16} strokeWidth={1.5}/></Select.Icon>
    </Select.Trigger>
    <Select.Portal><Select.Content position="popper" sideOffset={4} collisionPadding={8} className="select-menu">
      <Select.Viewport>{options.filter(item=>!required || item.props.value !== "").map(({props:option})=>
        <Select.Item key={String(option.value)} value={encode(String(option.value))} disabled={option.disabled} className="select-option">
          <Select.ItemText>{option.children}</Select.ItemText><Select.ItemIndicator><Check size={16} strokeWidth={1.5}/></Select.ItemIndicator>
        </Select.Item>)}</Select.Viewport>
    </Select.Content></Select.Portal>
  </Select.Root>;
}
