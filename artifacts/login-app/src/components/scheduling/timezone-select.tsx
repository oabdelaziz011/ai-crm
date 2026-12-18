import { useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  groupTimeZonesByRegion,
  listSupportedTimeZones,
  timeZoneCity,
  timeZoneSearchText,
} from "@workspace/scheduling-engine";

type TimeZoneSelectProps = {
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  id?: string;
};

export function TimeZoneSelect({ value, onValueChange, disabled = false, id }: TimeZoneSelectProps) {
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => groupTimeZonesByRegion(listSupportedTimeZones()), []);
  const selectedLabel = value ? `${timeZoneCity(value)} · ${value}` : "Select a time zone";

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="w-full justify-between font-normal"
          data-testid="appointment-timezone-select"
        >
          <span className="truncate">{selectedLabel}</span>
          <ChevronsUpDown className="ms-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <Command className="bg-transparent">
          <CommandInput placeholder="Search city, country, or IANA zone" className="h-10" />
          <CommandList>
            <CommandEmpty>No matching time zone.</CommandEmpty>
            {groups.map((group) => (
              <CommandGroup key={group.region} heading={group.region}>
                {group.zones.map((zone) => (
                  <CommandItem
                    key={zone}
                    value={timeZoneSearchText(zone)}
                    onSelect={() => {
                      onValueChange(zone);
                      setOpen(false);
                    }}
                    className="cursor-pointer"
                  >
                    <Check className={cn("me-2 h-4 w-4", value === zone ? "opacity-100" : "opacity-0")} />
                    <div className="min-w-0">
                      <p className="truncate text-sm">{timeZoneCity(zone)}</p>
                      <p className="truncate text-xs text-muted-foreground">{zone}</p>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
