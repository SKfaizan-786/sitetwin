import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";

HTMLElement.prototype.scrollIntoView ??= vi.fn();
HTMLElement.prototype.hasPointerCapture ??= () => false;
export function choose(field:string, name:string) {
  fireEvent.keyDown(screen.getByRole("combobox",{name:field}),{key:"Enter"});
  fireEvent.click(screen.getByRole("option",{name}));
}
