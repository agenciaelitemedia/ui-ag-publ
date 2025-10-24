import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { requestId } = await req.json();

    console.log('📨 Enviando fatura para pedido:', requestId);

    // Buscar o pedido de assinatura
    const { data: subscriptionRequest, error: requestError } = await supabase
      .from('subscription_requests')
      .select('*, subscription_plans(*)')
      .eq('id', requestId)
      .single();

    if (requestError || !subscriptionRequest) {
      console.error('❌ Pedido não encontrado:', requestError);
      return new Response(
        JSON.stringify({ success: false, error: 'Pedido não encontrado' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
      );
    }

    // Verificar se há dados de pagamento
    if (!subscriptionRequest.payment_data?.payment_url) {
      console.error('❌ Dados de pagamento não encontrados');
      return new Response(
        JSON.stringify({ success: false, error: 'Dados de pagamento não encontrados' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
      );
    }

    // Buscar templates do Asaas (apenas para mensagem)
    const { data: asaasConfig } = await supabase
      .from('asaas_config')
      .select('notification_templates')
      .single();

    console.log('🔍 Buscando instância admin...');

    // Buscar instância administrativa ativa do WhatsApp (como no reenvio de código)
    const { data: adminInstance, error: instanceError } = await supabase
      .from('whatsapp_instances')
      .select('*')
      .is('deleted_at', null)
      .eq('status', 'connected')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    console.log('📊 Resultado busca admin:', { 
      found: !!adminInstance, 
      error: instanceError?.message,
      instance_name: adminInstance?.instance_name,
      api_url: adminInstance?.api_url 
    });

    if (instanceError || !adminInstance) {
      console.error('❌ Instância admin não encontrada:', instanceError);
      return new Response(
        JSON.stringify({ success: false, error: 'Instância WhatsApp administrativa não configurada' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
      );
    }

    // Formatar mensagem com os dados do pedido
    const template = asaasConfig?.notification_templates?.invoice_created || 
      'Olá {nome}! Nova fatura gerada no valor de R$ {valor}, vencimento em {data_vencimento}. {link_pagamento}';

    const message = template
      .replace('{nome}', subscriptionRequest.full_name)
      .replace('{valor}', Number(subscriptionRequest.payment_data.value || 0).toFixed(2))
      .replace('{data_vencimento}', new Date(subscriptionRequest.payment_data.due_date).toLocaleDateString('pt-BR'))
      .replace('{link_pagamento}', subscriptionRequest.payment_data.payment_url);

    // Enviar via instância admin usando o MESMO endpoint do chat (/send/text)
    const baseUrlCandidate = adminInstance.api_url;
    const API_BASE_URL = (baseUrlCandidate && /^https?:\/\//i.test(baseUrlCandidate))
      ? baseUrlCandidate
      : 'https://atende-julia.uazapi.com';

    const chatId = `${String(subscriptionRequest.whatsapp_phone).replace(/\D/g, '')}@s.whatsapp.net`;
    const payload = { number: chatId, text: message };

    console.log('➡️ Enviando fatura via admin /send/text', { API_BASE_URL, number: chatId });

    let whatsappResponse: Response;
    try {
      whatsappResponse = await fetch(`${API_BASE_URL}/send/text`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'token': adminInstance.api_token || '',
        },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      console.error('❌ Falha na requisição WhatsApp (admin):', e);
      return new Response(
        JSON.stringify({ success: false, error: 'Falha de rede ao enviar WhatsApp' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
      );
    }

    if (!whatsappResponse.ok) {
      const errorText = await whatsappResponse.text();
      console.error('❌ Erro ao enviar WhatsApp (admin):', errorText);
      return new Response(
        JSON.stringify({ success: false, error: 'Erro ao enviar WhatsApp' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
      );
    }

    console.log('✅ Fatura enviada via WhatsApp com sucesso');

    return new Response(
      JSON.stringify({ success: true, message: 'Fatura enviada com sucesso' }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
    );

  } catch (error: any) {
    console.error('❌ Error in send-invoice-notification:', error);
    return new Response(
      JSON.stringify({ success: false, error: error?.message || 'Erro desconhecido' }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500 }
    );
  }
});
