/*
 * PolymagicPrice
 * Copyright (C) 2025 Rp Hobbyist
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { useState, useCallback, useEffect, useMemo, ReactNode } from 'react';
import { QuoteData } from '@/types/quote';
import { BatchQuoteContext, BatchQuoteContextType } from '@/contexts/BatchQuoteContext';
import { getQuotes, generateShortQuoteId, getBatchItems, saveBatchItems } from '@/lib/core/sessionStorage';
import { buildBatchQuote, totalBatchQuotes } from '@/lib/batchQuotes';

export const BatchQuoteProvider = ({ children }: { children: ReactNode }) => {
    const [batchItems, setBatchItems] = useState<QuoteData[]>(() => getBatchItems());

    // Persist whenever the tray changes.
    //
    // This goes through the store rather than calling localStorage directly: the bare
    // `setItem` that used to be here wrote full quote objects — thumbnails included — from an
    // effect, so a quota refusal reached the root error boundary, and the reload rehydrated the
    // same oversized value and crashed again. `saveBatchItems` reports a refusal instead, which
    // the app's storage-health listener turns into a message the shop can act on.
    useEffect(() => {
        saveBatchItems(batchItems);
    }, [batchItems]);

    const addItem = useCallback((item: QuoteData) => {
        const itemWithId = {
            ...item,
            id: item.id || `batch-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        };
        setBatchItems(prev => [...prev, itemWithId]);
    }, []);

    const removeItem = useCallback((index: number) => {
        setBatchItems(prev => prev.filter((_, i) => i !== index));
    }, []);

    const updateItem = useCallback((index: number, item: QuoteData) => {
        setBatchItems(prev => {
            const updated = [...prev];
            updated[index] = item;
            return updated;
        });
    }, []);

    const clearBatch = useCallback(() => {
        setBatchItems([]);
    }, []);

    // Calculate batch totals with industrial numerical ceilings.
    // Memoised because it is a dependency of saveBatchAsQuote and of the context value below:
    // recomputing it on every render of a provider that sits above the whole router gave both a
    // new identity each time, which re-ran every consumer.
    const batchTotals = useMemo(() => totalBatchQuotes(batchItems), [batchItems]);

    const saveBatchAsQuote = useCallback((projectName?: string): QuoteData => ({
        ...buildBatchQuote(batchItems, projectName, batchTotals),
        id: generateShortQuoteId(getQuotes()),
        createdAt: new Date().toISOString(),
    }), [batchItems, batchTotals]);

    const contextValue: BatchQuoteContextType = useMemo(() => ({
        batchItems,
        addItem,
        removeItem,
        updateItem,
        clearBatch,
        saveBatchAsQuote,
        batchTotals,
    }), [batchItems, addItem, removeItem, updateItem, clearBatch, saveBatchAsQuote, batchTotals]);

    return (
        <BatchQuoteContext.Provider value={contextValue}>
            {children}
        </BatchQuoteContext.Provider>
    );
};
