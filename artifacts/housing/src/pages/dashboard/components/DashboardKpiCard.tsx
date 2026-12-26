import React from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "wouter";

interface DashboardKpiCardProps {
  title: string;
  value: React.ReactNode;
  sub?: string;
  icon: React.ComponentType<{ className?: string }>;
  href?: string;
  color?: string;
  bg?: string;
  alert?: boolean;
  isLoading?: boolean;
}

export function DashboardKpiCard({
  title,
  value,
  sub,
  icon: Icon,
  href,
  color = "text-primary",
  bg = "bg-primary/10",
  alert,
  isLoading,
}: DashboardKpiCardProps) {
  if (isLoading) {
    return (
      <Card className="h-full flex flex-col justify-between bg-card/75 backdrop-blur-xl border border-border/50 shadow-md relative overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between pb-2 relative z-10">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="w-8 h-8 rounded-xl" />
        </CardHeader>
        <CardContent className="flex-1 flex flex-col justify-end relative z-10 pt-1 space-y-2">
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-3 w-32 max-w-full" />
        </CardContent>
      </Card>
    );
  }

  const cardContent = (
    <Card className="h-full flex flex-col justify-between bg-card/75 backdrop-blur-xl border border-border/50 shadow-md hover:shadow-xl hover:border-primary/40 hover:-translate-y-1 transition-all duration-300 relative overflow-hidden group cursor-pointer">
      {/* Top subtle glow */}
      <div
        className={`absolute -top-12 -right-12 w-32 h-32 rounded-full blur-3xl opacity-15 pointer-events-none transition-opacity duration-300 group-hover:opacity-30 ${bg}`}
      />

      <CardHeader className="flex flex-row items-center justify-between pb-2 relative z-10">
        <CardTitle className="text-xs sm:text-sm font-semibold text-muted-foreground group-hover:text-foreground transition-colors line-clamp-1">
          {title}
        </CardTitle>
        <div
          className={`p-2 rounded-xl ${bg} flex items-center justify-center shadow-xs transition-transform duration-300 group-hover:scale-110 shrink-0`}
        >
          <Icon className={`h-4 w-4 ${color}`} />
        </div>
      </CardHeader>

      <CardContent className="flex-1 flex flex-col justify-end relative z-10 pt-1">
        <div
          className={`text-2xl sm:text-3xl font-extrabold tracking-tight ${
            alert ? "text-orange-600 dark:text-orange-400" : "text-foreground"
          }`}
        >
          {value}
        </div>
        {sub && (
          <span
            className="mt-1 text-[11px] text-muted-foreground truncate"
            title={sub}
          >
            {sub}
          </span>
        )}
      </CardContent>

      {/* Bottom subtle accent line */}
      <div className="absolute inset-x-0 bottom-0 h-0.5 bg-gradient-to-r from-primary/30 to-violet-500/30 opacity-0 group-hover:opacity-100 transition-opacity" />
    </Card>
  );

  if (href) {
    return (
      <Link href={href} className="block h-full">
        {cardContent}
      </Link>
    );
  }

  return <div className="h-full">{cardContent}</div>;
}
