package com.tvpainel.app;

import android.content.Context;
import android.widget.FrameLayout;

/**
 * Área de exibição com o ajuste horizontal/vertical da TV (DisplayFit): os filhos
 * ganham o tamanho ajustado, centralizados. Abaixo de 100% sobra borda preta; acima,
 * as bordas são cortadas (útil quando a TV deixa sobra). O conteúdo é refeito no
 * tamanho novo (não esticado), então o texto continua nítido.
 */
final class FitLayout extends FrameLayout {

    private DisplayFit fit = DisplayFit.DEFAULT;

    FitLayout(Context context) {
        super(context);
        setClipChildren(true);
    }

    void setFit(DisplayFit next) {
        fit = next;
        requestLayout();
    }

    DisplayFit getFit() {
        return fit;
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int width = MeasureSpec.getSize(widthMeasureSpec);
        int height = MeasureSpec.getSize(heightMeasureSpec);
        setMeasuredDimension(width, height);
        int childWidth = MeasureSpec.makeMeasureSpec(DisplayFit.scaled(width, fit.horizontal), MeasureSpec.EXACTLY);
        int childHeight = MeasureSpec.makeMeasureSpec(DisplayFit.scaled(height, fit.vertical), MeasureSpec.EXACTLY);
        for (int i = 0; i < getChildCount(); i++) {
            getChildAt(i).measure(childWidth, childHeight);
        }
    }

    @Override
    protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
        int width = right - left;
        int height = bottom - top;
        for (int i = 0; i < getChildCount(); i++) {
            android.view.View child = getChildAt(i);
            int childLeft = (width - child.getMeasuredWidth()) / 2;
            int childTop = (height - child.getMeasuredHeight()) / 2;
            child.layout(childLeft, childTop, childLeft + child.getMeasuredWidth(), childTop + child.getMeasuredHeight());
        }
    }
}
